import { useCallback, useMemo } from 'react';
import { ArrowsClockwise, DownloadSimple, Question } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AnimatedCounter } from '@/components/rare/animated-counter';
import { Magnetic } from '@/components/beui/magnetic';
import { ActionSwapBlurIcon, ActionSwapBlurText } from '@/components/beui/action-swap-blur';
import { TextReveal } from '@/components/beui/text-reveal';
import { Loader } from '@/components/beui/loader';
import type { SessionBundle } from '../../data/types';
import { generateMoreQuiz } from '../../data';
import { setQuizGenerating, useQuizGenerating } from '../../lib/activeJobs';
import { buildAnkiTsv, ankiFilename } from '../../../shared/anki';
import {
  deleteQuizCard,
  updateQuizCard,
  updateQuizCardStatus,
} from '../../../storage/repository';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { QuizRunner, type QuizItem } from './QuizRunner';
import { AudioDrillControl } from './AudioDrillControl';

export interface QuizTabProps {
  bundle: SessionBundle;
  /** "Back to notes" secondary action on the result card. */
  onGoToNotes?: () => void;
  /** Re-reads the session bundle after card CRUD / generation. */
  onReloadBundle?: () => void;
}

const GENERATE_BATCH = 5;

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Session-scoped active recall over the persisted quiz cards. */
export function QuizTab({ bundle, onGoToNotes, onReloadBundle }: QuizTabProps) {
  const sessionId = bundle.session.id;
  const cards = bundle.quiz;
  const generating = useQuizGenerating(sessionId);

  const items = useMemo<QuizItem[]>(
    () =>
      cards.map((card) => ({
        id: card.id,
        question: card.question,
        answer: card.answer,
        timestamp: card.timestampSec,
        status: card.status,
      })),
    [cards],
  );

  const handleRate = useCallback(
    (item: QuizItem, knew: boolean) => {
      void (async () => {
        try {
          const updated = await updateQuizCardStatus(item.id, knew ? 'got_it' : 'review');
          if (!updated) {
            toast.error('Could not save your rating — this card may have been deleted.');
            return;
          }
          onReloadBundle?.();
        } catch (error) {
          toast.error(error instanceof Error ? error.message : 'Could not save your rating.');
        }
      })();
    },
    [onReloadBundle],
  );

  const handleUpdateItem = useCallback(
    async (item: QuizItem, patch: { question: string; answer: string }): Promise<boolean> => {
      try {
        const updated = await updateQuizCard(item.id, {
          question: patch.question,
          answer: patch.answer,
        });
        if (!updated) {
          toast.error('Could not save the card — it may have been deleted.');
          return false;
        }
        toast.success('Card updated.');
        onReloadBundle?.();
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not save the card.');
        return false;
      }
    },
    [onReloadBundle],
  );

  const handleDeleteItem = useCallback(
    async (item: QuizItem): Promise<boolean> => {
      try {
        const removed = await deleteQuizCard(item.id);
        if (!removed) {
          toast.error('Could not delete the card — it may already be gone.');
          return false;
        }
        toast.success('Card deleted.');
        onReloadBundle?.();
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not delete the card.');
        return false;
      }
    },
    [onReloadBundle],
  );

  const handleGenerateMore = useCallback(async () => {
    if (generating) return;
    setQuizGenerating(sessionId, true);
    try {
      const created = await generateMoreQuiz(sessionId, GENERATE_BATCH);
      if (created.length === 0) {
        toast.info('No new questions found — generate or refresh the note first, then try again.');
        return;
      }
      toast.success(
        `Added ${created.length} new ${created.length === 1 ? 'question' : 'questions'}.`,
      );
      onReloadBundle?.();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Could not generate more questions.',
      );
    } finally {
      setQuizGenerating(sessionId, false);
    }
  }, [generating, onReloadBundle, sessionId]);

  const handleExportAnki = useCallback(() => {
    if (cards.length === 0) return;
    const tsv = buildAnkiTsv(cards, {
      sessionTitle: bundle.session.title,
      concepts: bundle.session.concepts ?? [],
    });
    if (!tsv) {
      toast.error('Nothing to export — these cards have no questions yet.');
      return;
    }
    try {
      downloadTextFile(
        ankiFilename(bundle.session.title),
        tsv,
        'text/tab-separated-values;charset=utf-8',
      );
      toast.success(`Generated ${cards.length} Anki ${cards.length === 1 ? 'card' : 'cards'}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not export the deck.');
    }
  }, [bundle.session.concepts, bundle.session.title, cards]);

  const generateButton = (
    <Magnetic strength={0.22}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void handleGenerateMore()}
        disabled={generating}
        className="h-8 gap-1.5 rounded-full px-3.5 text-[12px]"
        title={`Generate ${GENERATE_BATCH} more cards from this session's note and transcript`}
      >
        {generating ? (
          <Loader variant="dots" size={16} label="Generating questions" className="text-[var(--text-secondary)]" />
        ) : (
          <ActionSwapBlurIcon value="idle" className="size-3.5">
            <ArrowsClockwise size={14} weight="bold" className="size-3.5" aria-hidden="true" />
          </ActionSwapBlurIcon>
        )}
        <ActionSwapBlurText value={generating ? 'generating' : 'idle'}>
          {generating ? 'Generating…' : 'Generate 5 More'}
        </ActionSwapBlurText>
      </Button>
    </Magnetic>
  );

  const exportButton = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={handleExportAnki}
      disabled={cards.length === 0}
      className="h-8 gap-1.5 rounded-full px-3.5 text-[12px]"
      title={
        cards.length === 0
          ? 'Generate some quiz cards first'
          : 'Generate Anki cards from this lecture'
      }
    >
      <DownloadSimple size={14} className="size-3.5" aria-hidden="true" />
      <span>Anki cards</span>
    </Button>
  );

  if (items.length === 0) {
    return (
      <div className="flex flex-col gap-3.5">
        <header className="mb-0.5 flex flex-col gap-0.5">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <h2 className="font-serif text-[19px] leading-snug font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                <TextReveal as="span" text="Review questions" stagger={0.025} blur={6} />
              </h2>
              <Badge
                variant="soft"
                className="h-auto min-h-[22px] px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
              >
                0 questions
              </Badge>
            </div>
            {generateButton}
          </div>
          <p className="text-[12.5px] leading-[1.5] text-[var(--text-secondary)]">
            Built from this session&apos;s key moments. Answer from memory, then reveal.
          </p>
        </header>
        <Empty className="rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--surface-inset)] px-[22px] py-8">
          <EmptyHeader className="gap-1.5">
            <EmptyMedia
              variant="icon"
              className="mb-1 size-11 rounded-[12px] bg-[var(--tile-sage)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-5"
            >
              <Question weight="duotone" />
            </EmptyMedia>
            <EmptyTitle className="font-serif text-[19px] leading-snug font-medium tracking-[-0.01em] text-[var(--text-primary)]">
              No review questions yet
            </EmptyTitle>
            <EmptyDescription className="max-w-[46ch] text-[13px] leading-[1.6] text-[var(--text-secondary)] [&_strong]:font-semibold [&_strong]:text-[var(--text-primary)]">
              Notes include review questions generated from the session&apos;s key moments. Pause
              the lecture or press <strong>Generate Note Now</strong> in the side panel, or generate
              extra cards from your current notes.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="w-auto flex-row flex-wrap justify-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => void handleGenerateMore()}
              disabled={generating}
              className="h-8 gap-1.5 rounded-full px-4 text-[12px]"
              title={`Generate ${GENERATE_BATCH} cards from this session's note and transcript`}
            >
              {generating ? (
                <Loader variant="dots" size={16} label="Generating questions" className="text-current" />
              ) : (
                <ArrowsClockwise size={14} weight="bold" className="size-3.5" aria-hidden="true" />
              )}
              <span>{generating ? 'Generating…' : 'Generate 5 More'}</span>
            </Button>
            {exportButton}
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3.5">
      <header className="mb-0.5 flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h2 className="font-serif text-[19px] leading-snug font-medium tracking-[-0.015em] text-[var(--text-primary)]">
            <TextReveal as="span" text="Review questions" stagger={0.025} blur={6} />
          </h2>
          <Badge
            variant="soft"
            className="h-auto min-h-[22px] px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
          >
            <AnimatedCounter value={items.length} duration={0.5} />{' '}
            {items.length === 1 ? 'question' : 'questions'}
          </Badge>
        </div>
        <p className="text-[12.5px] leading-[1.5] text-[var(--text-secondary)]">
          Built from this session&apos;s key moments. Answer from memory, then reveal.
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-2" role="group" aria-label="Quiz tools">
          {generateButton}
          <AudioDrillControl items={items} languageCode={bundle.session.noteLanguage ?? 'en-IN'} />
          {exportButton}
        </div>
      </header>
      <QuizRunner
        items={items}
        onGoToNotes={onGoToNotes}
        notesActionLabel="Back to notes"
        onRate={handleRate}
        onUpdateItem={handleUpdateItem}
        onDeleteItem={handleDeleteItem}
      />
    </div>
  );
}
