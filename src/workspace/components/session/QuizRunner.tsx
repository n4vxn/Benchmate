import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowCounterClockwise,
  Check,
  Clock,
  DotsThree,
  NotePencil,
  PencilSimple,
  Trash,
  X,
} from '@phosphor-icons/react';
import { useReducedMotion } from 'motion/react';
import { formatTimestamp } from '../../../shared/format';
import { AnimatedCounter } from '@/components/rare/animated-counter';
import { Magnetic } from '@/components/beui/magnetic';
import { ActionSwapBlurIcon, ActionSwapBlurText } from '@/components/beui/action-swap-blur';
import { DigitSwap } from '@/components/beui/digit-swap';
import { TextReveal } from '@/components/beui/text-reveal';
import { Loader } from '@/components/beui/loader';
import { IconTip } from './IconTip';
import type { QuizCardStatus } from '../../../shared/types';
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
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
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
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Field, FieldLabel } from '@/components/ui/field';
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from '@/components/ui/item';
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/textarea';
import './session.css';

/** One active-recall question, usable in the session Quiz tab or global Review. */
export interface QuizItem {
  id: string;
  question: string;
  answer: string;
  timestamp: number | null;
  sessionTitle?: string | null;
  sessionId?: string;
  playlistTitle?: string | null;
  /** Persisted study status; undefined for library-wide Review items. */
  status?: QuizCardStatus;
}

export interface QuizRunnerProps {
  items: QuizItem[];
  /** Shows the source session under the question (used by library-wide Review). */
  showSessionBadge?: boolean;
  /** When provided, the session badge becomes a button (e.g. to filter by session). */
  onSessionClick?: (sessionId: string) => void;
  /** Secondary action on the result card ("Back to notes"). */
  onGoToNotes?: () => void;
  notesActionLabel?: string;
  /** Persist the learner's self-rating for a card (called right before advancing). */
  onRate?: (item: QuizItem, knew: boolean) => void;
  /** Persist an edited question/answer; resolves true when the save succeeded. */
  onUpdateItem?: (
    item: QuizItem,
    patch: { question: string; answer: string },
  ) => Promise<boolean> | boolean;
  /** Delete a card; resolves true when the delete succeeded. */
  onDeleteItem?: (item: QuizItem) => Promise<boolean> | boolean;
}

interface QuizState {
  signature: string;
  index: number;
  phase: 'question' | 'revealed';
  results: Array<boolean | undefined>;
  finished: boolean;
}

function freshState(signature: string): QuizState {
  return { signature, index: 0, phase: 'question', results: [], finished: false };
}

/**
 * Keeps progress when cards are appended (e.g. "Generate 5 More"): the old id
 * list stays a prefix of the new one. Any other change starts fresh.
 */
function alignState(previous: QuizState, signature: string, ids: readonly string[]): QuizState {
  if (previous.signature === signature) return previous;
  const previousIds = previous.signature ? previous.signature.split('\u0001') : [];
  const isPrefix =
    previousIds.length > 0 &&
    previousIds.length <= ids.length &&
    previousIds.every((id, index) => id === ids[index]);
  if (isPrefix) return { ...previous, signature };
  return freshState(signature);
}

const rateButtonClass =
  'h-auto min-h-[46px] w-full gap-1.5 rounded-xl px-3 text-[14px] font-semibold active:scale-[0.985] [&_svg]:size-4';

const resultActionClass =
  'h-11 min-w-[160px] flex-1 basis-[180px] max-w-[240px] gap-2 rounded-full px-5 text-[13.5px] font-semibold [&_svg]:size-4';

/**
 * Active recall engine shared by the session Quiz tab and the global Review
 * view: question → "Show answer" → self-rate (Missed it / Got it) → score card
 * with the missed ideas listed for another pass. In the session tab the
 * optional `onRate` / `onUpdateItem` / `onDeleteItem` callbacks persist the
 * card's study status and edits.
 */
export function QuizRunner({
  items,
  showSessionBadge = false,
  onSessionClick,
  onGoToNotes,
  notesActionLabel = 'Back to notes',
  onRate,
  onUpdateItem,
  onDeleteItem,
}: QuizRunnerProps) {
  const ids = useMemo(() => items.map((item) => item.id), [items]);
  const signature = useMemo(() => ids.join('\u0001'), [ids]);

  const [stored, setStored] = useState<QuizState>(() => freshState(signature));
  const state = alignState(stored, signature, ids);

  // Keep the materialised state in sync so effects/restart operate on it.
  useEffect(() => {
    setStored((previous) => alignState(previous, signature, ids));
  }, [signature, ids]);

  const update = useCallback(
    (updater: (previous: QuizState) => QuizState) => {
      setStored((previous) =>
        updater(alignState(previous, signature, ids)),
      );
    },
    [ids, signature],
  );

  const total = items.length;
  const index = Math.min(state.index, Math.max(0, total - 1));
  const currentItem = items[index];

  const reduceMotion = useReducedMotion() ?? false;
  // A short "snap" beat after tapping a self-rating: the chosen button shows
  // its check / cross state before the runner advances.
  const [rating, setRating] = useState<{ index: number; knew: boolean } | null>(null);
  const ratingTimerRef = useRef<number | null>(null);
  const [editingItem, setEditingItem] = useState<QuizItem | null>(null);
  const [editQuestion, setEditQuestion] = useState('');
  const [editAnswer, setEditAnswer] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingItem, setDeletingItem] = useState<QuizItem | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const gotCount = state.results.reduce<number>((count, value) => count + (value === true ? 1 : 0), 0);
  const missedCount = state.results.reduce<number>(
    (count, value) => count + (value === false ? 1 : 0),
    0,
  );

  const progressValue = state.finished
    ? total
    : Math.min(total, index + (state.phase === 'revealed' ? 1 : 0));
  const progressPct = total > 0 ? (progressValue / total) * 100 : 0;

  const score = gotCount;
  const ratio = total > 0 ? score / total : 0;
  const missedItems = items.filter((_, itemIndex) => state.results[itemIndex] === false);

  // A new question set is a fresh start: never pull focus on its first render.
  useEffect(() => {
    shouldFocusRef.current = false;
    if (ratingTimerRef.current !== null) {
      window.clearTimeout(ratingTimerRef.current);
      ratingTimerRef.current = null;
    }
    setRating(null);
  }, [signature]);

  useEffect(
    () => () => {
      if (ratingTimerRef.current !== null) window.clearTimeout(ratingTimerRef.current);
    },
    [],
  );

  // Keyboard focus follows the flow once the learner has started interacting.
  const shouldFocusRef = useRef(false);
  const showButtonRef = useRef<HTMLButtonElement>(null);
  const gotItButtonRef = useRef<HTMLButtonElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!shouldFocusRef.current) return;
    if (state.finished) {
      resultRef.current?.focus({ preventScroll: true });
    } else if (state.phase === 'revealed') {
      gotItButtonRef.current?.focus({ preventScroll: true });
    } else {
      showButtonRef.current?.focus({ preventScroll: true });
    }
  }, [index, state.phase, state.finished, signature]);

  if (total === 0 || !currentItem) return null;

  const reveal = () => {
    shouldFocusRef.current = true;
    update((previous) => ({ ...previous, phase: 'revealed' }));
  };

  const rate = (knew: boolean) => {
    if (rating) return;
    shouldFocusRef.current = true;
    const ratedItem = currentItem;
    const ratedIndex = index;
    try {
      onRate?.(ratedItem, knew);
    } catch {
      /* Persistence failures are surfaced by the caller; keep the quiz flow. */
    }
    setRating({ index: ratedIndex, knew });
    if (ratingTimerRef.current !== null) window.clearTimeout(ratingTimerRef.current);
    ratingTimerRef.current = window.setTimeout(() => {
      ratingTimerRef.current = null;
      setRating(null);
      update((previous) => {
        const nextResults = previous.results.slice();
        nextResults[previous.index] = knew;
        if (previous.index >= total - 1) {
          return { ...previous, results: nextResults, finished: true, phase: 'revealed' };
        }
        return {
          ...previous,
          results: nextResults,
          index: previous.index + 1,
          phase: 'question',
        };
      });
    }, reduceMotion ? 0 : 420);
  };

  const restart = () => {
    shouldFocusRef.current = true;
    setStored(freshState(signature));
  };

  const openEditDialog = (item: QuizItem) => {
    setEditingItem(item);
    setEditQuestion(item.question);
    setEditAnswer(item.answer);
  };

  const handleSaveEdit = async () => {
    if (!editingItem || savingEdit || !onUpdateItem) return;
    const question = editQuestion.trim();
    const answer = editAnswer.trim();
    if (!question) return;
    setSavingEdit(true);
    try {
      const saved = await onUpdateItem(editingItem, { question, answer });
      if (saved) setEditingItem(null);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingItem || deletingBusy || !onDeleteItem) return;
    setDeletingBusy(true);
    try {
      const removed = await onDeleteItem(deletingItem);
      if (removed) setDeletingItem(null);
    } finally {
      setDeletingBusy(false);
    }
  };

  const renderSession = (item: QuizItem) => {
    if (!showSessionBadge || !item.sessionTitle) return null;
    if (onSessionClick && item.sessionId) {
      const sessionId = item.sessionId;
      return (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-auto min-h-[24px] max-w-[260px] gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          onClick={() => onSessionClick(sessionId)}
          title={`Show only questions from ${item.sessionTitle}`}
        >
          <span className="min-w-0 truncate">{item.sessionTitle}</span>
        </Button>
      );
    }
    return (
      <Badge
        variant="soft"
        className="h-auto min-h-[24px] max-w-[260px] px-2.5 py-0.5 text-[11.5px] font-medium"
      >
        <span className="min-w-0 truncate">{item.sessionTitle}</span>
      </Badge>
    );
  };

  if (state.finished) {
    const title =
      ratio >= 0.6 ? 'Strong recall — keep going.' : 'Good start — review the missed ideas once more.';
    const message =
      ratio === 1
        ? `You recalled all ${total} ${total === 1 ? 'idea' : 'ideas'}. Come back later to keep them fresh.`
        : ratio >= 0.6
          ? `You recalled ${score} of ${total}. A quick pass over the missed ideas will lock them in.`
          : `You recalled ${score} of ${total}. Reread the notes for the missed ideas, then give it another go.`;

    return (
      <div className="flex flex-col gap-3.5">
        <Card
          ref={resultRef}
          className="gap-0 rounded-2xl border-[var(--border-default)] bg-[var(--surface-card)] py-0 shadow-none animate-in fade-in slide-in-from-bottom-1 duration-200 focus:outline-none"
          role="group"
          aria-live="polite"
          aria-label={`Quiz complete. Score ${score} out of ${total}.`}
          tabIndex={-1}
        >
          <CardContent className="flex flex-col items-center gap-3 px-6 pt-8 pb-7 text-center">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.08em] text-[var(--text-tertiary)] uppercase">
              <span className="size-1.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />
              Session complete
            </span>

            <div className="flex items-baseline justify-center gap-1 text-[var(--text-primary)]">
              <AnimatedCounter
                value={score}
                duration={0.9}
                className="font-serif text-[64px] leading-none font-medium tracking-[-0.03em] tabular-nums"
              />
              <span className="font-serif text-[28px] leading-none font-normal text-[var(--text-tertiary)] tabular-nums">
                / {total}
              </span>
            </div>

            <TextReveal
              as="h3"
              key={title}
              text={title}
              stagger={0.03}
              blur={6}
              className="text-[19px] leading-[1.3] font-semibold tracking-[-0.01em] text-balance text-[var(--text-primary)]"
            />
            <p className="max-w-[46ch] text-[13.5px] leading-[1.6] text-[var(--text-secondary)]">
              {message}
            </p>

            <Progress
              value={Math.round(ratio * 100)}
              aria-label="Quiz score"
              className="h-2 w-full max-w-[300px] bg-[var(--surface-subtle)]"
            />

            {missedItems.length > 0 ? (
              <div className="mt-2 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-4 py-3.5 text-left">
                <span className="mb-2.5 block text-[10.5px] font-semibold tracking-[0.08em] text-[var(--text-secondary)] uppercase">
                  Worth another look ({missedItems.length})
                </span>
                <ItemGroup role="list" className="max-h-[220px] gap-3 overflow-y-auto">
                  {missedItems.map((item) => (
                    <Item
                      key={item.id}
                      role="listitem"
                      size="xs"
                      className="flex-col items-start gap-1 rounded-none border-0 border-l-2 border-[var(--accent)] px-0 py-0 pl-3 hover:bg-transparent"
                    >
                      <ItemContent className="min-w-0 gap-1">
                        <ItemTitle className="line-clamp-none w-auto text-[13px] leading-snug font-semibold break-words text-[var(--text-primary)]">
                          {item.question}
                        </ItemTitle>
                        <ItemDescription className="line-clamp-none text-[12.5px] leading-[1.55] break-words text-[var(--text-secondary)]">
                          {item.answer}
                        </ItemDescription>
                        {showSessionBadge && item.sessionTitle ? (
                          <span className="text-[11px] text-[var(--text-tertiary)]">
                            {item.sessionTitle}
                          </span>
                        ) : null}
                      </ItemContent>
                    </Item>
                  ))}
                </ItemGroup>
              </div>
            ) : (
              <Alert className="mt-2 w-full rounded-xl border-[var(--success-border)] bg-[var(--tile-sage)] px-3.5 py-3 text-[12.5px] text-[var(--text-primary)] [&>svg]:text-[var(--success)]">
                <Check aria-hidden="true" />
                <AlertTitle className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  Nothing missed
                </AlertTitle>
                <AlertDescription className="text-[12px] leading-[1.5] text-[var(--text-secondary)]">
                  You recalled every idea — come back later to keep them fresh.
                </AlertDescription>
              </Alert>
            )}

            <div className="mt-3 flex w-full flex-wrap justify-center gap-2.5">
              <Button type="button" onClick={restart} className={resultActionClass}>
                <ArrowCounterClockwise size={16} className="size-4" aria-hidden="true" />
                <span>Review again</span>
              </Button>
              {onGoToNotes ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={onGoToNotes}
                  className={resultActionClass}
                >
                  <NotePencil size={16} className="size-4" aria-hidden="true" />
                  <span>{notesActionLabel}</span>
                </Button>
              ) : null}
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const showTime = currentItem.timestamp != null && Number.isFinite(currentItem.timestamp);
  const canManageCard = Boolean(onUpdateItem || onDeleteItem);
  const wasGotIt = currentItem.status === 'got_it';

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
          <span className="text-[12.5px] font-medium text-[var(--text-secondary)] tabular-nums">
            Question{' '}
            <DigitSwap
              value={index + 1}
              className="align-baseline font-semibold text-[var(--text-primary)]"
            />{' '}
            of {total}
          </span>
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <Badge
              variant="success"
              className="h-auto min-h-[24px] px-2.5 py-0.5 text-[11.5px] font-semibold tabular-nums"
            >
              Got it{' '}
              <AnimatedCounter value={gotCount} duration={0.45} />
            </Badge>
            <Badge
              variant="danger"
              className="h-auto min-h-[24px] px-2.5 py-0.5 text-[11.5px] font-semibold tabular-nums"
            >
              Missed{' '}
              <AnimatedCounter value={missedCount} duration={0.45} />
            </Badge>
          </span>
        </div>
        <Progress
          value={progressPct}
          aria-label="Quiz progress"
          aria-valuetext={`Question ${index + 1} of ${total}`}
          className="h-1.5 bg-[var(--surface-subtle)]"
        />
      </div>

      <Card
        key={currentItem.id}
        className="session-reveal gap-0 rounded-2xl border-[var(--border-default)] bg-[var(--surface-card)] py-0 shadow-none"
        aria-label={`Question ${index + 1} of ${total}`}
        role="region"
      >
        <CardContent className="flex flex-col gap-4 px-5 pt-6 pb-6 sm:px-6">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <span className="text-[10.5px] font-semibold tracking-[0.09em] text-[var(--text-tertiary)] uppercase">
              Active recall
            </span>
            {renderSession(currentItem)}
            {wasGotIt ? (
              <Badge
                variant="success"
                className="h-auto min-h-[24px] gap-1 px-2.5 py-0.5 text-[11.5px] font-medium"
                title="You already marked this card Got it"
                aria-label="Previously marked Got it"
              >
                <Check size={12} weight="bold" className="size-3" aria-hidden="true" />
                <span>Got it</span>
              </Badge>
            ) : null}
            <span className="ml-auto inline-flex items-center gap-1">
              {showTime ? (
                <Badge
                  variant="outline"
                  className="h-auto min-h-[24px] gap-1 border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--text-secondary)] tabular-nums"
                >
                  <Clock size={12} className="size-3 text-[var(--text-tertiary)]" aria-hidden="true" />
                  {formatTimestamp(currentItem.timestamp ?? 0)}
                </Badge>
              ) : null}
              {canManageCard ? (
                <DropdownMenu>
                  <IconTip label="Card options">
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Card options for question ${index + 1}`}
                        className="rounded-full text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                      >
                        <DotsThree size={18} weight="bold" className="size-4" aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                  </IconTip>
                  <DropdownMenuContent align="end" className="session-menu w-[168px] rounded-xl">
                    {onUpdateItem ? (
                      <DropdownMenuItem
                        onSelect={() => openEditDialog(currentItem)}
                        className="gap-2 rounded-lg text-[13px]"
                      >
                        <PencilSimple size={14} className="size-3.5" aria-hidden="true" />
                        <span>Edit card</span>
                      </DropdownMenuItem>
                    ) : null}
                    {onDeleteItem ? (
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => setDeletingItem(currentItem)}
                        className="gap-2 rounded-lg text-[13px]"
                      >
                        <Trash size={14} className="size-3.5" aria-hidden="true" />
                        <span>Delete card</span>
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </span>
          </div>

          <h3 className="font-serif text-[23px] leading-[1.28] font-medium tracking-[-0.015em] break-words text-pretty text-[var(--text-primary)]">
            <TextReveal
              key={currentItem.id}
              as="span"
              text={currentItem.question}
              stagger={0.028}
              blur={7}
              spring={{ stiffness: 170, damping: 26, mass: 1 }}
            />
          </h3>

          {state.phase === 'revealed' ? (
            <div className="session-reveal flex flex-col gap-3.5" aria-live="polite">
              <div className="rounded-xl border border-[var(--border-subtle)] border-l-[3px] border-l-[var(--accent)] bg-[var(--tile-cream)] px-4 py-3.5">
                <span className="mb-1.5 block text-[10.5px] font-semibold tracking-[0.08em] text-[var(--text-secondary)] uppercase">
                  Answer
                </span>
                <p className="text-[14px] leading-[1.65] break-words whitespace-pre-wrap text-[var(--text-primary)]">
                  {currentItem.answer || 'No answer recorded yet — edit this card to add one.'}
                </p>
              </div>
              <div className="grid w-full grid-cols-2 gap-2.5">
                <Button
                  type="button"
                  variant="outline"
                  aria-disabled={rating !== null}
                  className={`${rateButtonClass} ${rating !== null ? 'pointer-events-none' : ''} border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger)] hover:border-[var(--danger)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger)] ${
                    rating?.knew === false ? 'session-rate--picked' : ''
                  }`}
                  onClick={() => rate(false)}
                >
                  <ActionSwapBlurIcon value={rating?.knew === false ? 'picked' : 'idle'} className="size-4">
                    <X size={16} weight={rating?.knew === false ? 'bold' : 'regular'} className="size-4" aria-hidden="true" />
                  </ActionSwapBlurIcon>
                  <ActionSwapBlurText value={rating?.knew === false ? 'picked' : 'idle'}>
                    {rating?.knew === false ? 'Marked for review' : 'Missed it'}
                  </ActionSwapBlurText>
                </Button>
                <Button
                  ref={gotItButtonRef}
                  type="button"
                  variant="outline"
                  aria-disabled={rating !== null}
                  className={`${rateButtonClass} ${rating !== null ? 'pointer-events-none' : ''} border-[var(--success-border)] bg-[var(--success-bg)] text-[var(--success)] hover:border-[var(--success)] hover:bg-[var(--success-bg)] hover:text-[var(--success)] ${
                    rating?.knew === true ? 'session-rate--picked' : ''
                  }`}
                  onClick={() => rate(true)}
                >
                  <span
                    className={
                      rating?.knew === true
                        ? 't-success-check inline-flex'
                        : 'inline-flex'
                    }
                    data-state={rating?.knew === true ? 'in' : undefined}
                  >
                    <Check size={16} weight="bold" className="size-4" aria-hidden="true" />
                  </span>
                  <ActionSwapBlurText value={rating?.knew === true ? 'picked' : 'idle'}>
                    {rating?.knew === true ? 'Got it — nice!' : 'Got it'}
                  </ActionSwapBlurText>
                </Button>
              </div>
            </div>
          ) : (
            <Magnetic strength={0.26} className="w-full">
              <Button
                ref={showButtonRef}
                type="button"
                className="h-11 w-full gap-2 rounded-full text-[14px] font-semibold"
                onClick={reveal}
              >
                <Check size={16} weight="bold" className="size-4" aria-hidden="true" />
                <span>Show answer</span>
              </Button>
            </Magnetic>
          )}
        </CardContent>
      </Card>

      <p className="text-center text-[12px] leading-[1.5] text-[var(--text-tertiary)]">
        Answer from memory first, then reveal and rate yourself honestly.
      </p>

      {/* Edit card dialog */}
      <Dialog
        open={editingItem !== null}
        onOpenChange={(open) => {
          if (!open && !savingEdit) setEditingItem(null);
        }}
      >
        <DialogContent className="session-dialog gap-4 rounded-2xl sm:max-w-md">
          <DialogHeader className="gap-1.5">
            <DialogTitle className="font-serif text-[21px] leading-snug font-medium tracking-[-0.015em] text-[var(--text-primary)]">
              Edit card
            </DialogTitle>
            <DialogDescription className="text-[12.5px] leading-[1.55] text-[var(--text-secondary)]">
              Changes are saved to this session&apos;s persisted quiz cards.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <Field className="gap-1.5">
              <FieldLabel
                htmlFor={`quiz-edit-question-${editingItem?.id ?? 'none'}`}
                className="text-[11px] font-semibold tracking-[0.06em] text-[var(--text-secondary)] uppercase"
              >
                Question
              </FieldLabel>
              <Textarea
                id={`quiz-edit-question-${editingItem?.id ?? 'none'}`}
                value={editQuestion}
                onChange={(event) => setEditQuestion(event.target.value)}
                rows={3}
                disabled={savingEdit}
                placeholder="What should you be able to recall?"
                className="min-h-[84px] resize-y rounded-xl border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2.5 text-[13.5px] leading-[1.55] text-[var(--text-primary)] shadow-none placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--border-focus)] focus-visible:ring-[3px] focus-visible:ring-[rgb(28_27_24/0.07)]"
              />
            </Field>
            <Field className="gap-1.5">
              <FieldLabel
                htmlFor={`quiz-edit-answer-${editingItem?.id ?? 'none'}`}
                className="text-[11px] font-semibold tracking-[0.06em] text-[var(--text-secondary)] uppercase"
              >
                Answer
              </FieldLabel>
              <Textarea
                id={`quiz-edit-answer-${editingItem?.id ?? 'none'}`}
                value={editAnswer}
                onChange={(event) => setEditAnswer(event.target.value)}
                rows={3}
                disabled={savingEdit}
                placeholder="The answer you want to recall"
                className="min-h-[84px] resize-y rounded-xl border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2.5 text-[13.5px] leading-[1.55] text-[var(--text-primary)] shadow-none placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--border-focus)] focus-visible:ring-[3px] focus-visible:ring-[rgb(28_27_24/0.07)]"
              />
            </Field>
          </div>
          <DialogFooter className="-mx-4 -mb-4 flex-col-reverse gap-2 rounded-b-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-4 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setEditingItem(null)}
              disabled={savingEdit}
              className="h-9 rounded-full px-4 text-[13px]"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => void handleSaveEdit()}
              disabled={savingEdit || editQuestion.trim().length === 0}
              className="h-9 gap-1.5 rounded-full px-4 text-[13px]"
            >
              {savingEdit ? (
                <Loader variant="dots" size={16} label="Saving card" className="text-current" />
              ) : (
                <Check size={14} weight="bold" className="size-3.5" aria-hidden="true" />
              )}
              <span>Save card</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete card confirmation */}
      <AlertDialog
        open={deletingItem !== null}
        onOpenChange={(open) => {
          if (!open && !deletingBusy) setDeletingItem(null);
        }}
      >
        <AlertDialogContent className="session-dialog rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-serif text-[19px] font-medium tracking-[-0.01em] text-[var(--text-primary)]">
              Delete this card?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[13px] leading-[1.55] text-[var(--text-secondary)]">
              &ldquo;{deletingItem?.question ?? ''}&rdquo; will be removed from this session&apos;s
              quiz. You can always generate more cards later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="rounded-full" disabled={deletingBusy}>
              Keep card
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deletingBusy}
              onClick={(event) => {
                event.preventDefault();
                void handleConfirmDelete();
              }}
              className="gap-1.5 rounded-full"
            >
              {deletingBusy ? (
                <Loader variant="dots" size={16} label="Deleting card" className="text-current" />
              ) : (
                <Trash size={14} className="size-3.5" aria-hidden="true" />
              )}
              <span>Delete card</span>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
