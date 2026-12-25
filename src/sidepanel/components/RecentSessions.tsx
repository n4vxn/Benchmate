import { useMemo, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowClockwise,
  ArrowSquareOut,
  CaretRight,
  Notebook,
  Play,
  Tray,
} from '@phosphor-icons/react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { formatTimestamp } from '../../shared/format';
import type { LibraryData, SessionLibraryItem } from '../../shared/types';
import { openWorkspaceSafe } from '../lib';

interface RecentSessionsProps {
  library: LibraryData | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

interface RecentEntry {
  session: SessionLibraryItem;
  playlistTitle: string | null;
}

const MAX_RECENT = 4;

/** Neutral pastel icon tiles, rotated by row so the list feels warm but calm. */
const ROW_TILES = ['bg-[var(--tile-cream)]', 'bg-[var(--tile-lavender)]', 'bg-[var(--tile-blush)]', 'bg-[var(--tile-sage)]'];

const PANEL_EASE = [0.22, 1, 0.36, 1] as const;

function timeValue(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Flattens playlist + standalone sessions, dedupes by session id, newest first. */
function collectRecentSessions(library: LibraryData): RecentEntry[] {
  const seen = new Set<string>();
  const entries: RecentEntry[] = [];
  const add = (session: SessionLibraryItem, playlistTitle: string | null): void => {
    if (seen.has(session.id)) return;
    seen.add(session.id);
    entries.push({ session, playlistTitle });
  };

  for (const group of library.playlists) {
    const playlistTitle = (group.playlist.title ?? '').trim() || null;
    for (const session of group.sessions) add(session, playlistTitle);
  }
  for (const session of library.standalone) add(session, null);

  entries.sort((a, b) => timeValue(b.session.updatedAt) - timeValue(a.session.updatedAt));
  return entries.slice(0, MAX_RECENT);
}

/** One recent session: shadcn Item layout rendered on top of a ghost Button for keyboard access. */
function RecentRow({ entry, index }: { entry: RecentEntry; index: number }) {
  const { session, playlistTitle } = entry;
  const title = session.title.trim() || 'Untitled video';
  const subtitle = playlistTitle || (session.channel ?? '').trim() || 'Untitled video';
  const hasDraft = session.latestNoteVersion !== null && session.latestNoteVersion > 0;
  const noteLabel = hasDraft ? `v${session.latestNoteVersion} draft` : 'No note yet';
  const amountLabel =
    session.totalBufferedSeconds > 0
      ? `${formatTimestamp(session.totalBufferedSeconds)} buffered`
      : `${session.chunkCount} chunk${session.chunkCount === 1 ? '' : 's'}`;

  return (
    <Item asChild size="sm" className="rounded-xl">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto w-full min-w-0 justify-start gap-3 rounded-xl px-2.5 py-2.5 text-left font-normal whitespace-normal hover:bg-[var(--surface-inset)]"
        onClick={() => openWorkspaceSafe({ sessionId: session.id })}
        title={`Open “${title}” in the workspace`}
      >
        <ItemMedia
          variant="icon"
          className={cn('size-9 rounded-xl text-[var(--tile-icon)]', ROW_TILES[index % ROW_TILES.length])}
          aria-hidden="true"
        >
          {hasDraft ? <Notebook weight="duotone" className="size-4" /> : <Play weight="fill" className="size-3.5" />}
        </ItemMedia>
        <ItemContent className="min-w-0 flex-1 gap-1">
          <ItemTitle className="line-clamp-1 w-full text-[14px] leading-snug font-medium text-foreground">
            {title}
          </ItemTitle>
          <ItemDescription className="truncate text-[12px] leading-snug text-muted-foreground">
            {subtitle}
          </ItemDescription>
          <div
            className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] leading-snug text-muted-foreground tabular-nums"
            title={`${noteLabel} · ${amountLabel}`}
          >
            <Badge
              variant="outline"
              className={cn(
                'h-[18px] px-1.5 text-[10.5px] font-medium',
                hasDraft
                  ? 'border-[var(--border-default)] text-foreground'
                  : 'border-[var(--border-subtle)] text-muted-foreground',
              )}
            >
              {noteLabel}
            </Badge>
            <span className="min-w-0 truncate">{amountLabel}</span>
          </div>
        </ItemContent>
        <ItemActions className="shrink-0 gap-0 self-center">
          <CaretRight weight="bold" className="size-3.5 text-muted-foreground" aria-hidden="true" />
        </ItemActions>
      </Button>
    </Item>
  );
}

function RecentSkeleton() {
  return (
    <Card
      className="gap-0 rounded-2xl border-[var(--border-default)] p-2 shadow-none"
      aria-busy="true"
    >
      <span className="sr-only">Loading recent sessions…</span>
      <ItemGroup className="gap-0" aria-hidden="true">
        {[0, 1].map((index) => (
          <Item key={index} size="sm" className="gap-3 rounded-xl px-2.5 py-2.5">
            <ItemMedia variant="icon" className="self-center">
              <Skeleton className="size-9 rounded-xl bg-[var(--surface-subtle)]" />
            </ItemMedia>
            <ItemContent className="gap-2">
              <Skeleton className="h-3.5 w-3/4 rounded-full" />
              <Skeleton className="h-3 w-1/2 rounded-full" />
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    </Card>
  );
}

/** Compact list of the newest sessions; each row deep-links into the workspace. */
export function RecentSessions({ library, loading, error, onRetry }: RecentSessionsProps) {
  const reduce = useReducedMotion() ?? false;
  const recent = useMemo(() => (library ? collectRecentSessions(library) : []), [library]);

  let body: ReactNode;
  if (library === null) {
    body =
      error !== null ? (
        <Alert
          variant="destructive"
          className="gap-1 rounded-xl border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2.5"
        >
          <AlertTitle className="text-[13px] font-semibold">Couldn’t load recent sessions</AlertTitle>
          <AlertDescription className="text-[12.5px] leading-snug break-words">{error}</AlertDescription>
          <Button type="button" variant="outline" size="sm" className="mt-2 w-fit" onClick={onRetry}>
            <ArrowClockwise weight="bold" className="size-3.5" aria-hidden="true" />
            <span>Try again</span>
          </Button>
        </Alert>
      ) : (
        <RecentSkeleton />
      );
  } else if (recent.length === 0) {
    body = (
      <Card className="gap-0 rounded-2xl border-[var(--border-default)] p-0 shadow-none">
        <Empty className="p-6">
          <EmptyHeader className="gap-2">
            <EmptyMedia
              variant="icon"
              className="mb-1 size-10 rounded-2xl bg-[var(--tile-cream)] text-[var(--tile-icon)]"
            >
              <Tray weight="duotone" className="size-5" aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle className="text-[15px] font-semibold tracking-[-0.01em]">No sessions yet</EmptyTitle>
            <EmptyDescription className="text-[12.5px] leading-relaxed text-muted-foreground">
              Press play on a video and start listening, or open the workspace to load the sample library.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" variant="outline" size="sm" onClick={() => openWorkspaceSafe()}>
              <ArrowSquareOut weight="bold" className="size-3.5" aria-hidden="true" />
              <span>Open Workspace</span>
            </Button>
          </EmptyContent>
        </Empty>
      </Card>
    );
  } else {
    body = (
      /* transitions.dev panel-reveal (Motion): rows fade/blur/rise as the list changes. */
      <Card
        className="gap-0 rounded-2xl border-[var(--border-default)] p-1.5 shadow-none"
        aria-busy={loading}
      >
        <ItemGroup className="gap-0">
          <AnimatePresence initial={false}>
            {recent.map((entry, index) => (
              <motion.div
                key={entry.session.id}
                layout={reduce ? false : 'position'}
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8, filter: 'blur(2px)' }}
                animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6, filter: 'blur(2px)' }}
                transition={{ duration: reduce ? 0.15 : 0.3, ease: PANEL_EASE }}
                className="min-w-0"
              >
                {index > 0 ? <ItemSeparator className="mx-3 my-0 w-auto bg-[var(--border-subtle)]" /> : null}
                <RecentRow entry={entry} index={index} />
              </motion.div>
            ))}
          </AnimatePresence>
        </ItemGroup>
      </Card>
    );
  }

  return (
    <section className="flex min-w-0 flex-col gap-2.5" aria-labelledby="sp-recent-heading">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <h2 id="sp-recent-heading" className="text-[13px] leading-none font-semibold tracking-[-0.005em] text-foreground">
          Recent sessions
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="-my-1 -mr-1.5 gap-0.5 rounded-full px-2 text-[12px] text-muted-foreground hover:text-foreground"
          onClick={() => openWorkspaceSafe()}
          title="Open the full library in the workspace"
        >
          <span>View all</span>
          <CaretRight weight="bold" className="size-3" aria-hidden="true" />
        </Button>
      </div>
      {body}
    </section>
  );
}
