import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ListChecks, WarningCircle } from '@phosphor-icons/react';
import { TextReveal } from '@/components/beui/text-reveal';
import { AnimatedCounter } from '@/components/rare/animated-counter';
import { Loader } from '@/components/beui/loader';
import type { LibraryData } from '../../shared/types';
import type { ReviewItem } from '../data/types';
import { loadReviewItems } from '../data';
import { QuizRunner, type QuizItem } from '../components/session/QuizRunner';
import type { SessionTab } from '../components/session/types';
import { errorMessage } from '../../shared/ui-utils';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import './review.css';

export interface ReviewViewProps {
  library: LibraryData | null;
  onOpenSession: (sessionId: string, tab?: SessionTab) => void;
}

interface ReviewSessionGroup {
  sessionId: string;
  sessionTitle: string;
  count: number;
}

const ALL_SESSIONS = 'all';

const reviewCardClass =
  'gap-0 rounded-2xl border-[var(--border-default)] bg-[var(--surface-card)] py-0 shadow-none';

const filterItemClass =
  'h-8 min-h-8 max-w-[300px] flex-none gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-none transition-colors hover:border-[var(--border-default)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] data-[state=on]:border-transparent data-[state=on]:bg-[var(--action-primary)] data-[state=on]:text-[var(--action-primary-fg)] data-[state=on]:hover:bg-[var(--action-primary-hover)] data-[state=on]:hover:text-[var(--action-primary-fg)]';

function countBadgeClass(active: boolean): string {
  return active
    ? 'h-auto min-h-[18px] min-w-[18px] justify-center rounded-full border-transparent bg-[color-mix(in_srgb,var(--action-primary-fg)_22%,transparent)] px-1.5 py-0 text-[10px] font-semibold text-[var(--action-primary-fg)] tabular-nums'
    : 'h-auto min-h-[18px] min-w-[18px] justify-center rounded-full border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-1.5 py-0 text-[10px] font-semibold text-[var(--text-secondary)] tabular-nums';
}

/**
 * Global Review view: active recall across every session's review questions.
 * Items are grouped by session so the learner can practise the whole library or
 * focus on one video. Reuses the same QuizRunner as the session Quiz tab.
 */
export function ReviewView({ library, onOpenSession }: ReviewViewProps) {
  const [items, setItems] = useState<ReviewItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string>(ALL_SESSIONS);
  const requestRef = useRef(0);

  const loadReview = useCallback(async () => {
    requestRef.current += 1;
    const token = requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const loaded = await loadReviewItems();
      if (requestRef.current !== token) return;
      setItems(Array.isArray(loaded) ? loaded : []);
    } catch (caught) {
      if (requestRef.current !== token) return;
      setError(errorMessage(caught) || 'Review questions could not be loaded.');
    } finally {
      if (requestRef.current === token) setLoading(false);
    }
  }, []);

  // Reload on mount and whenever the library snapshot changes.
  const libraryStamp = library?.generatedAt ?? '';
  useEffect(() => {
    void loadReview();
  }, [loadReview, libraryStamp]);

  useEffect(
    () => () => {
      requestRef.current += 1;
    },
    [],
  );

  const reviewItems = useMemo<ReviewItem[]>(() => items ?? [], [items]);

  const sessions = useMemo<ReviewSessionGroup[]>(() => {
    const grouped = new Map<string, ReviewSessionGroup>();
    for (const item of reviewItems) {
      const existing = grouped.get(item.sessionId);
      if (existing) {
        existing.count += 1;
      } else {
        grouped.set(item.sessionId, {
          sessionId: item.sessionId,
          sessionTitle: item.sessionTitle?.trim() || 'Untitled session',
          count: 1,
        });
      }
    }
    return [...grouped.values()];
  }, [reviewItems]);

  const activeSessionId =
    selectedSessionId !== ALL_SESSIONS && sessions.some((group) => group.sessionId === selectedSessionId)
      ? selectedSessionId
      : ALL_SESSIONS;

  // Drop a stale filter when that session no longer has review questions.
  useEffect(() => {
    if (
      selectedSessionId !== ALL_SESSIONS &&
      !sessions.some((group) => group.sessionId === selectedSessionId)
    ) {
      setSelectedSessionId(ALL_SESSIONS);
    }
  }, [sessions, selectedSessionId]);

  const filteredItems = useMemo<ReviewItem[]>(
    () =>
      activeSessionId === ALL_SESSIONS
        ? reviewItems
        : reviewItems.filter((item) => item.sessionId === activeSessionId),
    [reviewItems, activeSessionId],
  );

  const quizItems = useMemo<QuizItem[]>(
    () =>
      filteredItems.map((item) => ({
        id: item.id,
        question: item.question,
        answer: item.answer,
        timestamp: item.timestamp,
        sessionId: item.sessionId,
        sessionTitle: item.sessionTitle,
        playlistTitle: item.playlistTitle,
      })),
    [filteredItems],
  );

  const handleFilterChange = useCallback((value: string) => {
    if (value) setSelectedSessionId(value);
  }, []);

  const handleSessionClick = useCallback((sessionId: string) => {
    setSelectedSessionId(sessionId);
  }, []);

  const handleGoToNotes =
    activeSessionId !== ALL_SESSIONS
      ? () => onOpenSession(activeSessionId, 'notes')
      : undefined;

  const hasItems = items !== null && !error && reviewItems.length > 0;
  const ready = !loading && !error && items !== null;

  return (
    <div className="review-view">
      <div className="review-page">
        <header className="flex flex-col gap-1.5 px-1 pt-1">
          <h1 className="font-serif text-[30px] leading-[1.1] font-medium tracking-[-0.02em] text-[var(--text-primary)] max-[520px]:text-[26px]">
            <TextReveal as="span" text="Review" stagger={0.035} blur={8} />
          </h1>
          <p className="text-[13.5px] leading-[1.6] text-[var(--text-secondary)]">
            Active recall from your generated notes&apos; review questions.
          </p>
          {hasItems ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <Badge
                variant="outline"
                className="h-auto min-h-6 gap-1 border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--text-secondary)] tabular-nums"
              >
                <strong className="font-semibold text-[var(--text-primary)]">
                  <AnimatedCounter value={reviewItems.length} duration={0.6} />
                </strong>{' '}
                {reviewItems.length === 1 ? 'question' : 'questions'}
              </Badge>
              <Badge
                variant="outline"
                className="h-auto min-h-6 gap-1 border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--text-secondary)] tabular-nums"
              >
                <strong className="font-semibold text-[var(--text-primary)]">
                  <AnimatedCounter value={sessions.length} duration={0.6} />
                </strong>{' '}
                {sessions.length === 1 ? 'session' : 'sessions'}
              </Badge>
              <span className="inline-flex items-center px-0.5 text-[12px] font-medium text-[var(--text-tertiary)] max-[520px]:hidden">
                Answer from memory, then rate yourself
              </span>
            </div>
          ) : null}
        </header>

        {hasItems ? (
          <ToggleGroup
            type="single"
            value={activeSessionId}
            onValueChange={handleFilterChange}
            aria-label="Filter review questions by session"
            className="flex w-full flex-wrap gap-1.5 px-0.5"
          >
            <ToggleGroupItem value={ALL_SESSIONS} className={filterItemClass}>
              <span className="min-w-0 truncate">All sessions</span>
              <Badge
                variant={activeSessionId === ALL_SESSIONS ? 'secondary' : 'soft'}
                className={countBadgeClass(activeSessionId === ALL_SESSIONS)}
              >
                {reviewItems.length}
              </Badge>
            </ToggleGroupItem>
            {sessions.map((group) => {
              const active = activeSessionId === group.sessionId;
              return (
                <ToggleGroupItem
                  key={group.sessionId}
                  value={group.sessionId}
                  title={group.sessionTitle}
                  className={filterItemClass}
                >
                  <span className="min-w-0 truncate">{group.sessionTitle}</span>
                  <Badge
                    variant={active ? 'secondary' : 'soft'}
                    className={countBadgeClass(active)}
                  >
                    {group.count}
                  </Badge>
                </ToggleGroupItem>
              );
            })}
          </ToggleGroup>
        ) : null}

        {loading ? (
          <Card
            className={`${reviewCardClass} gap-3 px-[22px] pt-5 pb-[22px]`}
            aria-busy="true"
            aria-label="Loading review questions"
          >
            <div className="flex items-center justify-between gap-2.5">
              <Loader variant="dots" size={18} label="Loading review questions" className="text-[var(--text-secondary)]" />
              <Skeleton className="h-[22px] w-[148px] rounded-full" />
            </div>
            <Skeleton className="h-1.5 w-full rounded-full" />
            <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-5 py-6">
              <Skeleton className="h-[11px] w-24 rounded-full" />
              <Skeleton className="h-[24px] w-[88%] rounded-full" />
              <Skeleton className="h-[24px] w-[62%] rounded-full" />
              <Skeleton className="mt-2 h-11 w-full rounded-full" />
            </div>
          </Card>
        ) : error ? (
          <Card className={reviewCardClass} role="alert">
            <Empty className="border-0 px-6 py-10">
              <EmptyHeader className="gap-2.5">
                <EmptyMedia
                  variant="icon"
                  className="mb-1 size-[52px] rounded-[15px] bg-[var(--tile-blush)] text-[var(--danger)] [&_svg:not([class*='size-'])]:size-6"
                >
                  <WarningCircle weight="duotone" />
                </EmptyMedia>
                <EmptyTitle className="font-serif text-[24px] leading-snug font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                  We couldn&apos;t load your review questions
                </EmptyTitle>
              </EmptyHeader>
              <EmptyContent className="max-w-[460px]">
                <Alert
                  variant="destructive"
                  className="border-[var(--danger-border)] bg-[var(--danger-bg)] text-left text-[13px] [&>svg]:text-[var(--danger)]"
                >
                  <WarningCircle weight="duotone" aria-hidden="true" />
                  <AlertTitle className="text-[13px] font-semibold text-[var(--text-primary)]">
                    Review questions could not be loaded
                  </AlertTitle>
                  <AlertDescription className="text-[13px] leading-normal text-[var(--text-secondary)]">
                    {error}
                  </AlertDescription>
                </Alert>
                <Button type="button" onClick={() => void loadReview()}>
                  Try again
                </Button>
              </EmptyContent>
            </Empty>
          </Card>
        ) : ready && reviewItems.length === 0 ? (
          <Card className={reviewCardClass}>
            <Empty className="border-0 px-6 py-10">
              <EmptyHeader className="gap-2.5">
                <EmptyMedia
                  variant="icon"
                  className="mb-1 size-[52px] rounded-[15px] bg-[var(--tile-sage)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-6"
                >
                  <ListChecks weight="duotone" />
                </EmptyMedia>
                <EmptyTitle className="font-serif text-[24px] leading-snug font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                  Nothing to review yet
                </EmptyTitle>
                <EmptyDescription className="max-w-[48ch] text-[13.5px] leading-[1.6] text-[var(--text-secondary)] [&_strong]:font-semibold [&_strong]:text-[var(--text-primary)]">
                  Generate a note first — review questions are built from each session&apos;s key
                  moments. Open <strong>Home</strong> in the rail, pick a session, and use{' '}
                  <strong>Generate Note Now</strong> in the side panel.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </Card>
        ) : (
          <Card
            className={`${reviewCardClass} px-5 pt-5 pb-5 max-[520px]:px-3.5 max-[520px]:pt-4 max-[520px]:pb-4`}
            aria-label="Active recall"
            role="region"
          >
            <QuizRunner
              key={activeSessionId}
              items={quizItems}
              showSessionBadge={activeSessionId === ALL_SESSIONS}
              onSessionClick={activeSessionId === ALL_SESSIONS ? handleSessionClick : undefined}
              onGoToNotes={handleGoToNotes}
              notesActionLabel="Back to notes"
            />
          </Card>
        )}
      </div>
    </div>
  );
}
