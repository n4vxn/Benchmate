import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowsClockwise,
  ArrowSquareOut,
  CircleNotch,
  DotsThree,
  MagnifyingGlass,
  PencilSimple,
  Play,
  Playlist as PlaylistIcon,
  Sparkle,
  Trash,
  Video,
  Warning,
} from '@phosphor-icons/react';
import { Magnetic } from '@/components/beui/magnetic';
import { TextReveal } from '@/components/beui/text-reveal';
import { TextShimmer } from '@/components/beui/text-shimmer';
import { AnimatedCounter } from '@/components/rare/animated-counter';
import { ScrollProgress } from '@/components/rare/scroll-progress';
import { toast } from 'sonner';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { formatTimestamp } from '../../shared/format';
import { formatDateTime, formatRelativeTime, errorMessage } from '../../shared/ui-utils';
import type { LibraryData, PlaylistLibraryGroup, SessionLibraryItem } from '../../shared/types';
import {
  deletePlaylist,
  deleteSession,
  renamePlaylist,
  renameSession,
} from '../../storage/repository';
import { navigate, sessionHash, type SessionTab } from '../lib/router';

/* -------------------------------------------------------------------------- */
/* Props / helpers                                                            */
/* -------------------------------------------------------------------------- */

export interface LibraryViewProps {
  library: LibraryData | null;
  loading: boolean;
  error: string | null;
  seeding: boolean;
  onOpenSession: (sessionId: string, tab?: SessionTab) => void;
  onSeedDemo: () => void | Promise<void>;
  onRefresh: () => void | Promise<void>;
}

type CrudTarget = { kind: 'session' | 'playlist'; id: string; title: string };

function noteStateLabel(session: SessionLibraryItem): string {
  return session.latestNoteVersion !== null ? `v${session.latestNoteVersion} draft` : 'No note yet';
}

function channelLabel(session: SessionLibraryItem): string {
  return session.channel.trim() || 'Unknown channel';
}

function sessionTitleOf(session: SessionLibraryItem): string {
  return session.title.trim() || 'Untitled video';
}

function playlistTitleOf(group: PlaylistLibraryGroup): string {
  return group.playlist.title.trim() || 'Untitled playlist';
}

function timestampOf(value: string): number {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

function isEmptyLibrary(library: LibraryData | null): boolean {
  if (!library) return false;
  return library.playlists.length === 0 && library.standalone.length === 0;
}

/** Modifier-aware in-app hash link: plain clicks route through the hash router. */
function handleHashLink(hash: string, callback?: () => void) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    callback?.();
    navigate(hash);
  };
}

/* -------------------------------------------------------------------------- */
/* Session row                                                                */
/* -------------------------------------------------------------------------- */

interface SessionRowProps {
  session: SessionLibraryItem;
  onOpenSession: (sessionId: string) => void;
  onRename: (target: CrudTarget) => void;
  onDelete: (target: CrudTarget) => void;
}

function SessionRow({ session, onOpenSession, onRename, onDelete }: SessionRowProps) {
  const title = sessionTitleOf(session);
  const hasNote = session.latestNoteVersion !== null;
  const exactUpdated = formatDateTime(session.updatedAt);
  const target: CrudTarget = { kind: 'session', id: session.id, title };
  const meta = `${channelLabel(session)} · ${formatTimestamp(session.duration)}`;

  return (
    <Item
      role="listitem"
      className="flex-nowrap gap-3 rounded-xl border-transparent px-2.5 py-3 hover:bg-[var(--surface-subtle)]/70 sm:px-3 [&_a:hover]:bg-transparent"
    >
      <ItemMedia
        variant="icon"
        className="size-9 shrink-0 rounded-xl bg-[var(--tile-lavender)] text-[var(--tile-icon)]"
      >
        <Play weight="fill" aria-hidden="true" />
      </ItemMedia>

      <ItemContent className="min-w-0 gap-1">
        <ItemTitle className="min-w-0 text-[15px] font-medium tracking-[-0.01em]">
          <Button
            asChild
            variant="link"
            size="sm"
            className="block h-auto max-w-full min-w-0 justify-start p-0 text-left text-[15px] leading-snug font-medium break-words whitespace-normal text-[var(--text-primary)] underline-offset-4 hover:text-[var(--text-primary)] hover:decoration-[var(--accent)]"
          >
            <a
              href={sessionHash(session.id)}
              data-session-id={session.id}
              title={`Open ${title}`}
              onClick={handleHashLink(sessionHash(session.id), () => onOpenSession(session.id))}
            >
              {title}
            </a>
          </Button>
        </ItemTitle>
        <ItemDescription className="truncate text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
          {meta}
        </ItemDescription>
      </ItemContent>

      <ItemActions className="shrink-0 gap-1.5">
        <Badge
          variant={hasNote ? 'secondary' : 'outline'}
          className={cn(
            'hidden h-6 px-2.5 tabular-nums sm:inline-flex',
            !hasNote && 'text-[var(--text-secondary)]',
          )}
        >
          {noteStateLabel(session)}
        </Badge>
        <span
          className="hidden w-[72px] text-right text-xs whitespace-nowrap text-[var(--text-tertiary)] md:inline"
          title={`Updated ${exactUpdated}`}
        >
          {formatRelativeTime(session.updatedAt)}
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              aria-label={`Actions for ${title}`}
              title="Session actions"
            >
              <DotsThree size={20} weight="bold" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuLabel>Session</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onOpenSession(session.id)}>
              <ArrowSquareOut weight="duotone" aria-hidden="true" />
              Open
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onRename(target)}>
              <PencilSimple weight="duotone" aria-hidden="true" />
              Rename…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onDelete(target)}>
              <Trash weight="duotone" aria-hidden="true" />
              Delete…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ItemActions>
    </Item>
  );
}

/* -------------------------------------------------------------------------- */
/* Playlist accordion card                                                    */
/* -------------------------------------------------------------------------- */

interface PlaylistCardProps {
  group: PlaylistLibraryGroup;
  sessions: SessionLibraryItem[];
  onOpenSession: (sessionId: string) => void;
  onRename: (target: CrudTarget) => void;
  onDelete: (target: CrudTarget) => void;
}

function PlaylistCard({ group, sessions, onOpenSession, onRename, onDelete }: PlaylistCardProps) {
  const title = playlistTitleOf(group);
  const latestUpdate = group.sessions.reduce(
    (latest, session) => Math.max(latest, timestampOf(session.updatedAt)),
    0,
  );
  const updatedLabel = latestUpdate > 0 ? formatRelativeTime(new Date(latestUpdate).toISOString()) : null;
  const videoLabel = `${group.sessions.length} ${group.sessions.length === 1 ? 'video' : 'videos'}`;
  const target: CrudTarget = { kind: 'playlist', id: group.playlist.id, title };

  return (
    <AccordionItem
      value={group.playlist.id}
      className="rounded-2xl border border-[var(--border-subtle)] bg-card shadow-none not-last:border-b-0"
    >
      <div className="flex items-center gap-1 pr-2.5">
        <AccordionTrigger className="min-w-0 flex-1 items-center gap-3 py-4 pr-1 pl-4 text-left hover:no-underline sm:pl-5">
          <span className="flex min-w-0 flex-1 items-center gap-3.5">
            <ItemMedia
              variant="icon"
              className="size-11 shrink-0 rounded-2xl bg-[var(--tile-cream)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-5"
            >
              <PlaylistIcon weight="duotone" aria-hidden="true" />
            </ItemMedia>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span
                className="truncate text-[15px] leading-tight font-semibold tracking-[-0.01em] text-[var(--text-primary)]"
                title={title}
              >
                {title}
              </span>
              <span className="truncate text-[12.5px] leading-snug text-[var(--text-secondary)] tabular-nums">
                {videoLabel}
                {updatedLabel ? ` · Updated ${updatedLabel}` : ''}
              </span>
            </span>
          </span>
        </AccordionTrigger>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="shrink-0 rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              aria-label={`Actions for playlist ${title}`}
              title="Playlist actions"
            >
              <DotsThree size={20} weight="bold" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuLabel>Playlist</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onRename(target)}>
              <PencilSimple weight="duotone" aria-hidden="true" />
              Rename playlist…
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => onDelete(target)}>
              <Trash weight="duotone" aria-hidden="true" />
              Delete playlist…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <AccordionContent className="h-auto px-2 pt-0 pb-2.5 [&_a]:no-underline! [&_a:hover]:no-underline! sm:px-3">
        <div className="border-t border-[var(--border-subtle)] pt-2">
          {sessions.length === 0 ? (
            <p className="px-2.5 py-3 text-[13px] text-[var(--text-secondary)]">
              No videos in this playlist yet.
            </p>
          ) : (
            <ItemGroup className="gap-0.5">
              {sessions.map((session, index) => (
                <div key={session.id} className="contents">
                  {index > 0 ? (
                    <Separator className="my-0.5 bg-[var(--border-subtle)]" />
                  ) : null}
                  <SessionRow
                    session={session}
                    onOpenSession={onOpenSession}
                    onRename={onRename}
                    onDelete={onDelete}
                  />
                </div>
              ))}
            </ItemGroup>
          )}
        </div>
      </AccordionContent>
    </AccordionItem>
  );
}

/* -------------------------------------------------------------------------- */
/* Loading / empty states                                                     */
/* -------------------------------------------------------------------------- */

function LibrarySkeleton() {
  return (
    <div className="flex flex-col gap-9" aria-busy="true" aria-label="Loading library">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-9 w-40 rounded-full bg-[var(--surface-active)]" />
        <Skeleton className="h-4 w-64 rounded-full bg-[var(--surface-active)]/70" />
      </div>
      <div className="flex flex-col gap-3">
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="flex items-center gap-3 rounded-2xl px-3 py-3">
            <Skeleton className="size-9 shrink-0 rounded-xl bg-[var(--surface-subtle)]" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-2/5 rounded-full bg-[var(--surface-subtle)]" />
              <Skeleton className="h-3 w-1/4 rounded-full bg-[var(--surface-subtle)]" />
            </div>
            <Skeleton className="h-6 w-20 rounded-full bg-[var(--surface-subtle)]" />
          </div>
        ))}
      </div>
    </div>
  );
}

interface SeedButtonProps {
  seeding: boolean;
  onSeedDemo: () => void | Promise<void>;
}

function SeedButton({ seeding, onSeedDemo }: SeedButtonProps) {
  return (
    <Magnetic strength={0.28} className="inline-flex">
      <Button
        type="button"
        variant="default"
        size="lg"
        onClick={() => void onSeedDemo()}
        disabled={seeding}
        className="px-6"
      >
        {seeding ? (
          <>
            <Spinner className="size-4" aria-hidden="true" />
            <TextShimmer duration={1.8}>Loading sample…</TextShimmer>
          </>
        ) : (
          <>
            <Sparkle weight="fill" aria-hidden="true" />
            Load sample library
          </>
        )}
      </Button>
    </Magnetic>
  );
}

/* -------------------------------------------------------------------------- */
/* Library view                                                               */
/* -------------------------------------------------------------------------- */

export function LibraryView({
  library,
  loading,
  error,
  seeding,
  onOpenSession,
  onSeedDemo,
  onRefresh,
}: LibraryViewProps) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string[]>(() =>
    (library?.playlists ?? []).map((group) => group.playlist.id),
  );
  const [renameTarget, setRenameTarget] = useState<CrudTarget | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CrudTarget | null>(null);
  const [deleting, setDeleting] = useState(false);

  const playlists = library?.playlists ?? [];
  const standalone = library?.standalone ?? [];
  const isEmpty = isEmptyLibrary(library);
  const hasPlaylists = playlists.length > 0;
  const rootRef = useRef<HTMLDivElement | null>(null);

  const allSessions = useMemo(
    () => [...playlists.flatMap((group) => group.sessions), ...standalone],
    [playlists, standalone],
  );
  const totalVideos = allSessions.length;
  const totalPlaylists = playlists.length;
  const totalNotes = allSessions.filter((session) => session.latestNoteVersion !== null).length;

  // Playlist accordion starts fully expanded and follows the set of playlists.
  const playlistKey = playlists.map((group) => group.playlist.id).join('\u0001');
  useEffect(() => {
    setExpanded(playlistKey ? playlistKey.split('\u0001') : []);
  }, [playlistKey]);

  const normalizedQuery = query.trim().toLowerCase();
  const matchesSession = (session: SessionLibraryItem): boolean => {
    if (!normalizedQuery) return true;
    const haystack = `${sessionTitleOf(session)} ${session.channel ?? ''} ${session.sourceType ?? ''}`.toLowerCase();
    return haystack.includes(normalizedQuery);
  };

  const filteredPlaylists = useMemo(() => {
    if (!normalizedQuery) {
      return playlists.map((group) => ({
        group,
        sessions: group.sessions.slice().sort((a, b) => timestampOf(b.updatedAt) - timestampOf(a.updatedAt)),
      }));
    }
    const result: Array<{ group: PlaylistLibraryGroup; sessions: SessionLibraryItem[] }> = [];
    for (const group of playlists) {
      const titleMatch = playlistTitleOf(group).toLowerCase().includes(normalizedQuery);
      const sessions = group.sessions.filter((session) => matchesSession(session));
      if (titleMatch || sessions.length > 0) {
        result.push({ group, sessions: titleMatch && sessions.length === 0 ? group.sessions.slice() : sessions });
      }
    }
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlists, normalizedQuery]);

  const filteredStandalone = useMemo(
    () =>
      standalone
        .filter((session) => matchesSession(session))
        .slice()
        .sort((a, b) => timestampOf(b.updatedAt) - timestampOf(a.updatedAt)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [standalone, normalizedQuery],
  );

  const totalResults = useMemo(() => {
    const inPlaylists = filteredPlaylists.reduce((sum, entry) => sum + entry.sessions.length, 0);
    return inPlaylists + filteredStandalone.length;
  }, [filteredPlaylists, filteredStandalone]);

  const scrollSections = useMemo(() => {
    const list: Array<{ id: string; label: string }> = [];
    if (hasPlaylists && filteredPlaylists.length > 0) list.push({ id: 'ws-playlists-title', label: 'Playlists' });
    if (filteredStandalone.length > 0) list.push({ id: 'ws-videos-title', label: 'Videos' });
    return list;
  }, [hasPlaylists, filteredPlaylists.length, filteredStandalone.length]);

  const refreshLabel = loading ? 'Refreshing library…' : 'Refresh library';

  /* ------------------------------- CRUD actions ----------------------------- */

  const openRename = (target: CrudTarget) => {
    setRenameValue(target.title);
    setRenameTarget(target);
  };

  const handleRenameSubmit = async () => {
    if (!renameTarget || renaming) return;
    const next = renameValue.trim();
    if (!next) {
      toast.error('Title cannot be empty');
      return;
    }
    setRenaming(true);
    try {
      if (renameTarget.kind === 'session') {
        const updated = await renameSession(renameTarget.id, next);
        if (!updated) {
          toast.error('Session could not be found');
        } else {
          toast.success('Renamed');
        }
      } else {
        const updated = await renamePlaylist(renameTarget.id, next);
        if (!updated) {
          toast.error('Playlist could not be found');
        } else {
          toast.success('Playlist renamed');
        }
      }
      setRenameTarget(null);
      await onRefresh();
    } catch (submitError) {
      toast.error(`Could not rename: ${errorMessage(submitError)}`);
    } finally {
      setRenaming(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      if (deleteTarget.kind === 'session') {
        const removed = await deleteSession(deleteTarget.id);
        if (removed) toast.success('Video deleted');
        else toast.info('Session was already removed');
      } else {
        const removed = await deletePlaylist(deleteTarget.id);
        if (removed) toast.success('Playlist removed');
        else toast.info('Playlist was already removed');
      }
      setDeleteTarget(null);
      await onRefresh();
    } catch (submitError) {
      toast.error(`Could not delete: ${errorMessage(submitError)}`);
    } finally {
      setDeleting(false);
    }
  };

  /* --------------------------------- Sections ------------------------------- */

  const handleOpen = (sessionId: string) => onOpenSession(sessionId);

  const playlistsSection =
    hasPlaylists && filteredPlaylists.length > 0 ? (
      <section
        aria-labelledby="ws-playlists-title"
        className="flex flex-col gap-3"
        data-section="playlists"
      >
        <div className="flex items-baseline justify-between gap-3">
          <h2
            id="ws-playlists-title"
            className="font-serif text-[22px] leading-tight font-medium tracking-[-0.015em] text-[var(--text-primary)]"
          >
            Playlists
          </h2>
          <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
            {playlists.length} {playlists.length === 1 ? 'playlist' : 'playlists'}
          </span>
        </div>
        <Accordion
          type="multiple"
          value={expanded}
          onValueChange={setExpanded}
          className="flex flex-col gap-3"
        >
          {filteredPlaylists.map(({ group, sessions }) => (
            <PlaylistCard
              key={group.playlist.id}
              group={group}
              sessions={sessions}
              onOpenSession={handleOpen}
              onRename={openRename}
              onDelete={setDeleteTarget}
            />
          ))}
        </Accordion>
      </section>
    ) : null;

  const videosSection =
    filteredStandalone.length > 0 ? (
      <section aria-labelledby="ws-videos-title" className="flex flex-col gap-3" data-section="videos">
        <div className="flex items-baseline justify-between gap-3">
          <h2
            id="ws-videos-title"
            className="font-serif text-[22px] leading-tight font-medium tracking-[-0.015em] text-[var(--text-primary)]"
          >
            Videos
          </h2>
          <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
            {filteredStandalone.length} {filteredStandalone.length === 1 ? 'video' : 'videos'}
          </span>
        </div>
        <Card className="gap-0 rounded-2xl border border-[var(--border-subtle)] bg-card px-1.5 py-1.5 shadow-none">
          <ItemGroup className="gap-0.5">
            {filteredStandalone.map((session, index) => (
              <div key={session.id} className="contents">
                {index > 0 ? <Separator className="my-0.5 bg-[var(--border-subtle)]" /> : null}
                <SessionRow
                  session={session}
                  onOpenSession={handleOpen}
                  onRename={openRename}
                  onDelete={setDeleteTarget}
                />
              </div>
            ))}
          </ItemGroup>
        </Card>
      </section>
    ) : null;

  /* ---------------------------------- Body ---------------------------------- */

  let body;
  if (!library && loading) {
    body = <LibrarySkeleton />;
  } else if (!library) {
    body = (
      <Alert variant="destructive" className="ws-shake ws-reveal max-w-xl rounded-2xl bg-card">
        <Warning weight="duotone" aria-hidden="true" />
        <AlertTitle>Couldn&apos;t load your library</AlertTitle>
        <AlertDescription>
          {error ?? 'The local library has not been loaded yet. Try refreshing.'}
        </AlertDescription>
        <AlertAction>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void onRefresh()}
            className="rounded-full"
          >
            Retry
          </Button>
        </AlertAction>
      </Alert>
    );
  } else if (isEmpty) {
    body = (
      <Empty className="ws-reveal min-h-[340px] rounded-2xl border border-dashed border-[var(--border-default)] bg-card px-6 py-12">
        <EmptyHeader className="max-w-lg gap-3">
          <EmptyMedia
            variant="icon"
            className="size-14 rounded-2xl bg-[var(--tile-cream)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-7"
          >
            <Video weight="duotone" aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle className="font-serif text-[26px] leading-tight font-medium tracking-[-0.01em] text-[var(--text-primary)]">
            <TextReveal as="span" text="No videos yet" split="word" stagger={0.06} yOffset="30%" blur={8} />
          </EmptyTitle>
          <EmptyDescription className="max-w-md text-[14px] leading-relaxed text-[var(--text-secondary)]">
            Open the side panel on a YouTube or other video page to start listening. Sessions appear
            here as individual videos, and videos from the same playlist group together
            automatically.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="max-w-md gap-3">
          <SeedButton seeding={seeding} onSeedDemo={onSeedDemo} />
          <p className="text-xs leading-relaxed text-[var(--text-tertiary)]">
            Or load the sample library to explore notes, playlists and review questions.
          </p>
        </EmptyContent>
      </Empty>
    );
  } else {
    body = (
      <div key="library-content" className="ws-reveal flex flex-col gap-9">
        {error ? (
          <Alert variant="destructive" className="ws-shake rounded-2xl bg-card">
            <Warning weight="duotone" aria-hidden="true" />
            <AlertTitle>Couldn&apos;t refresh the library</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
            <AlertAction>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void onRefresh()}
                className="rounded-full"
              >
                Retry
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        {totalResults === 0 ? (
          <Empty className="min-h-[280px] rounded-2xl border border-dashed border-[var(--border-default)] bg-card px-6 py-10">
            <EmptyHeader className="max-w-md gap-2.5">
              <EmptyMedia
                variant="icon"
                className="size-12 rounded-2xl bg-[var(--tile-lavender)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-[24px]"
              >
                <MagnifyingGlass weight="duotone" aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle className="font-serif text-[22px] leading-tight font-medium tracking-[-0.01em] text-[var(--text-primary)]">
                No videos match “{query.trim()}”
              </EmptyTitle>
              <EmptyDescription className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                Try a different title, channel or playlist name.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                type="button"
                variant="outline"
                onClick={() => setQuery('')}
                className="bg-card"
              >
                Clear search
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <>
            {playlistsSection}
            {videosSection}
          </>
        )}
      </div>
    );
  }

  /* --------------------------------- Render --------------------------------- */

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto bg-[var(--bg-app)]"
    >
      <div className="mx-auto flex w-full max-w-[1000px] flex-1 flex-col gap-8 px-5 pt-3 pb-16 sm:px-8 sm:pt-4">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="flex min-w-0 flex-col gap-1.5">
            <TextReveal
              as="h1"
              text="Home"
              split="word"
              stagger={0.07}
              yOffset="34%"
              blur={10}
              className="font-serif text-[32px] leading-[1.1] font-medium tracking-[-0.02em] text-[var(--text-primary)] sm:text-[38px]"
            />
            <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              {library && !isEmpty
                ? 'Your videos and study notes.'
                : 'Your individual videos and study notes, all on this device.'}
            </p>
            {library && !isEmpty ? (
              <div className="mt-0.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--text-secondary)]">
                <span className="inline-flex items-baseline gap-1">
                  <AnimatedCounter
                    value={totalVideos}
                    className="text-[13px] font-semibold text-[var(--text-primary)]"
                  />
                  <span>{totalVideos === 1 ? 'video' : 'videos'}</span>
                </span>
                <span className="inline-flex items-baseline gap-1">
                  <AnimatedCounter
                    value={totalPlaylists}
                    className="text-[13px] font-semibold text-[var(--text-primary)]"
                  />
                  <span>{totalPlaylists === 1 ? 'playlist' : 'playlists'}</span>
                </span>
                <span className="inline-flex items-baseline gap-1">
                  <AnimatedCounter
                    value={totalNotes}
                    className="text-[13px] font-semibold text-[var(--text-primary)]"
                  />
                  <span>{totalNotes === 1 ? 'note drafted' : 'notes drafted'}</span>
                </span>
              </div>
            ) : null}
          </div>
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2 sm:flex-none sm:flex-nowrap">
            <InputGroup className="h-9 w-full min-w-0 rounded-full border border-[var(--border-default)] bg-card px-1 sm:w-[232px]">
              <InputGroupAddon align="inline-start" className="pl-2 text-[var(--text-tertiary)]">
                <MagnifyingGlass size={16} weight="bold" aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search videos…"
                aria-label="Search videos"
                className="h-8 text-[13px] text-[var(--text-primary)]"
              />
            </InputGroup>
            <Magnetic strength={0.18} className="inline-flex">
              <Button
                type="button"
                variant="outline"
                onClick={() => void onRefresh()}
                disabled={loading}
                aria-label={refreshLabel}
                title={refreshLabel}
                className="h-9 shrink-0 border-[var(--border-default)] bg-card px-4"
              >
                <span className="t-icon-swap" data-state={loading ? 'b' : 'a'} aria-hidden="true">
                  <span className="t-icon" data-icon="a">
                    <ArrowsClockwise size={14} weight="bold" />
                  </span>
                  <span className="t-icon" data-icon="b">
                    <CircleNotch size={14} weight="bold" className="animate-spin" />
                  </span>
                </span>
                {loading ? <TextShimmer duration={1.8}>Refreshing…</TextShimmer> : 'Refresh'}
              </Button>
            </Magnetic>
          </div>
        </header>

        {body}
      </div>

      {library && !isEmpty && scrollSections.length > 0 ? (
        <ScrollProgress
          containerRef={rootRef}
          sections={scrollSections}
          offset={150}
          className="bottom-5 z-30"
        />
      ) : null}

      {/* Rename dialog (session or playlist) */}
      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open && !renaming) setRenameTarget(null);
        }}
      >
        <DialogContent className="rounded-2xl border border-[var(--border-subtle)] bg-card">
          <DialogHeader>
            <DialogTitle className="font-serif text-[22px] font-medium tracking-[-0.01em]">
              <TextReveal
                as="span"
                text={renameTarget?.kind === 'playlist' ? 'Rename playlist' : 'Rename video'}
                split="word"
                stagger={0.05}
                yOffset="30%"
                blur={8}
              />
            </DialogTitle>
            <DialogDescription>
              {renameTarget?.kind === 'playlist'
                ? 'Choose a new name for this playlist. Only the title changes.'
                : 'Give this video a title that is easier to find in your library.'}
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleRenameSubmit();
            }}
          >
            <div className="flex flex-col gap-2">
              <Label htmlFor="library-rename-input">
                {renameTarget?.kind === 'playlist' ? 'Playlist title' : 'Video title'}
              </Label>
              <Input
                id="library-rename-input"
                value={renameValue}
                onChange={(event) => setRenameValue(event.target.value)}
                placeholder={renameTarget?.kind === 'playlist' ? 'Playlist title' : 'Video title'}
                autoFocus
                maxLength={200}
                disabled={renaming}
                className="h-10 rounded-xl bg-card px-3 text-[14px]"
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenameTarget(null)}
                disabled={renaming}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={renaming || renameValue.trim().length === 0}>
                {renaming ? <Spinner className="size-3.5" aria-hidden="true" /> : null}
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation (session or playlist) */}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent className="rounded-2xl border border-[var(--border-subtle)] bg-card">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-serif text-[22px] font-medium tracking-[-0.01em]">
              {deleteTarget?.kind === 'playlist' ? 'Delete this playlist?' : 'Delete this video?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.kind === 'playlist'
                ? `“${deleteTarget?.title ?? 'Playlist'}” will be removed. Its videos stay in your library as individual videos; nothing else is deleted.`
                : `“${deleteTarget?.title ?? 'Untitled video'}” and its notes, quizzes, transcripts and chat will be permanently deleted from this device. This can't be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                void handleDeleteConfirm();
              }}
            >
              {deleting ? (
                <Spinner className="size-3.5" aria-hidden="true" />
              ) : (
                <Trash weight="duotone" aria-hidden="true" />
              )}
              {deleteTarget?.kind === 'playlist' ? 'Delete playlist' : 'Delete video'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
