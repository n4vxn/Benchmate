import { useCallback, useEffect, useState } from 'react';
import {
  ArrowSquareOut,
  BookOpen,
  CaretDown,
  CaretUp,
  Clock,
  Globe,
  Lightbulb,
  Microphone,
  NotePencil,
  Play,
  Tag,
  Translate,
  YoutubeLogo,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import { ActionSwapBlurIcon, ActionSwapBlurText } from '@/components/beui/action-swap-blur';
import { TextReveal } from '@/components/beui/text-reveal';
import { IconTip } from './IconTip';
import type { SessionBundle } from '../../data/types';
import { formatTimestamp } from '../../../shared/format';
import { sendBackgroundCommand } from '../../../shared/messaging';
import { TRANSCRIPT_MODE_OPTIONS, languageLabel } from '../../../shared/settings';
import type { EngineSnapshot, TranscriptMode } from '../../../shared/types';
import { hostnameLabel, isSafeHttpUrl } from '../../../shared/ui-utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Item, ItemContent, ItemGroup, ItemMedia } from '@/components/ui/item';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { RenderedMarkdown } from '../shared/RenderedMarkdown';
import { TranscriptRow } from './TranscriptRow';

export interface SourcePaneProps {
  bundle: SessionBundle;
  summaryExpanded: boolean;
  onToggleSummary: () => void;
  onEditInNotes: () => void;
  /** Hidden when the study pane is not visible (source-only layout). Defaults to true. */
  canEditInNotes?: boolean;
  /** Re-reads the active session bundle after a background session-option change. */
  onReloadBundle?: () => void;
}

const MAX_VISIBLE_CHAPTERS = 2;
const MAX_VISIBLE_CONCEPTS = 6;

const SOURCE_TYPE_LABELS: Record<string, string> = {
  generic: 'Web page',
  'audio-only': 'Audio only',
};

const pillBaseClass =
  'h-auto min-h-6 max-w-full gap-1.5 px-2.5 py-1 text-[12px] leading-[1.3] font-medium [&>svg]:size-[13px]';

const DEFAULT_TRANSCRIPT_MODE: TranscriptMode = 'codemix';

function normalizeTranscriptMode(value: string | null | undefined): TranscriptMode {
  return TRANSCRIPT_MODE_OPTIONS.some((option) => option.value === value)
    ? (value as TranscriptMode)
    : DEFAULT_TRANSCRIPT_MODE;
}

function backgroundAvailable(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
}

/**
 * Left pane of the Session View: a calm reader for the source video — origin
 * row, serif title, source pills, concise summary card, metadata and the
 * transcript with filler/ad skips kept in place but de-emphasised.
 */
export function SourcePane({
  bundle,
  summaryExpanded,
  onToggleSummary,
  onEditInNotes,
  canEditInNotes = true,
  onReloadBundle,
}: SourcePaneProps) {
  const { session, playlist, transcript } = bundle;

  // Transcript mode (upcoming chunks): optimistic local value, synced to the
  // session record whenever a fresh bundle arrives.
  const [mode, setMode] = useState<TranscriptMode>(() =>
    normalizeTranscriptMode(session.transcriptMode),
  );
  const [savingMode, setSavingMode] = useState(false);

  useEffect(() => {
    setMode(normalizeTranscriptMode(session.transcriptMode));
  }, [session.id, session.transcriptMode]);

  useEffect(() => {
    setSavingMode(false);
  }, [session.id]);

  const handleModeChange = useCallback(
    (value: string) => {
      if (!value) return;
      const next = normalizeTranscriptMode(value);
      const previous = mode;
      if (next === previous || savingMode) return;
      const label =
        TRANSCRIPT_MODE_OPTIONS.find((option) => option.value === next)?.label ?? next;
      if (!backgroundAvailable()) {
        toast.error('Connect the extension background to change session options.');
        return;
      }
      setMode(next);
      setSavingMode(true);
      void (async () => {
        try {
          const result = await sendBackgroundCommand<EngineSnapshot>({
            target: 'background',
            type: 'SET_SESSION_OPTIONS',
            sessionId: session.id,
            patch: { transcriptMode: next },
          });
          if (!result.ok) {
            setMode(previous);
            toast.error(result.message || 'Could not change the transcript mode.');
            return;
          }
          toast.success(`Transcript mode: ${label}`);
          onReloadBundle?.();
        } catch (error) {
          setMode(previous);
          toast.error(
            error instanceof Error ? error.message : 'Could not change the transcript mode.',
          );
        } finally {
          setSavingMode(false);
        }
      })();
    },
    [mode, savingMode, session.id, onReloadBundle],
  );

  const detectedRaw = (session.detectedLanguage ?? '').trim();
  const detectedLabel = detectedRaw ? languageLabel(detectedRaw) : '';

  const safeUrl = isSafeHttpUrl(session.url) ? session.url : null;
  const host = hostnameLabel(safeUrl) || 'youtube.com';
  const channel = session.channel.trim() || 'Unknown channel';
  const chapters = session.chapters ?? [];
  const visibleChapters = chapters.slice(0, MAX_VISIBLE_CHAPTERS);
  const hiddenChapterCount = chapters.length - visibleChapters.length;
  const sourceTypeLabel = session.sourceType ? SOURCE_TYPE_LABELS[session.sourceType] : undefined;
  const isAudioOnlySource = session.sourceType === 'audio-only';
  const allConcepts = session.concepts ?? [];
  const visibleConcepts = allConcepts.slice(0, MAX_VISIBLE_CONCEPTS);
  const hiddenConceptCount = allConcepts.length - visibleConcepts.length;

  const summary = (bundle.summaryMarkdown ?? '').trim();
  const hasSummary = summary.length > 0;
  // Only clip + fade summaries that can actually overflow the collapsed height.
  const canExpand = summary.length > 200;
  const summaryClipped = hasSummary && !summaryExpanded && canExpand;

  // Resume timestamp: furthest watched position (or last transcript end / buffered seconds).
  const maxWatchedEnd = (session.watchedRanges ?? []).reduce(
    (max, range) => (Array.isArray(range) && typeof range[1] === 'number' ? Math.max(max, range[1]) : max),
    0,
  );
  const lastTranscriptEnd = transcript.reduce(
    (max, entry) => (typeof entry.endTime === 'number' ? Math.max(max, entry.endTime) : max),
    0,
  );
  const resumeSeconds = Math.max(0, Math.floor(Math.max(maxWatchedEnd, lastTranscriptEnd, session.totalBufferedSeconds || 0)));
  const resumeUrl = (() => {
    if (!safeUrl) return null;
    if (resumeSeconds <= 0) return safeUrl;
    try {
      const parsed = new URL(safeUrl);
      if (parsed.hostname.includes('youtube.com') || parsed.hostname.includes('youtu.be')) {
        parsed.searchParams.set('t', `${resumeSeconds}s`);
        return parsed.toString();
      }
    } catch {
      /* fallback to original URL */
    }
    return safeUrl;
  })();

  return (
    <section className="session-pane session-source" aria-label="Source video and transcript">
      <div className="session-source__inner">
        <header className="session-source__header">
          <div className="flex flex-wrap items-center justify-between gap-2">
          <Item
            size="xs"
            className="w-fit max-w-full flex-nowrap items-center gap-2.5 rounded-none border-0 p-0 hover:bg-transparent"
          >
            <ItemMedia
              variant="icon"
              className="size-8 shrink-0 rounded-[10px] bg-[var(--tile-cream)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-4"
            >
              <YoutubeLogo size={16} weight="duotone" className="size-4" aria-hidden="true" />
            </ItemMedia>
            <ItemContent className="min-w-0 flex-row items-center !gap-x-1.5">
              {safeUrl ? (
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`${channel} — open original video`}
                  aria-label={`Open ${channel} video on ${host}`}
                  className="inline-flex min-w-0 items-center gap-1 text-[13px] leading-[1.4] font-medium text-[var(--text-secondary)] underline-offset-[3px] hover:text-[var(--text-primary)] hover:underline"
                >
                  <span className="max-w-[240px] truncate max-[1050px]:max-w-[160px]">{channel}</span>
                  <ArrowSquareOut size={12} className="size-3 shrink-0 opacity-65" aria-hidden="true" />
                </a>
              ) : (
                <span
                  className="max-w-[240px] truncate text-[13px] leading-[1.4] font-medium text-[var(--text-secondary)] max-[1050px]:max-w-[160px]"
                  title={channel}
                >
                  {channel}
                </span>
              )}
            </ItemContent>
          </Item>

          {resumeUrl ? (
            <Button
              asChild
              size="sm"
              className="h-8 shrink-0 gap-1.5 rounded-full bg-[var(--action-primary)] px-3.5 text-[12px] font-medium text-white shadow-none hover:opacity-90"
            >
              <a
                href={resumeUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={resumeSeconds > 0 ? `Resume video from ${formatTimestamp(resumeSeconds)}` : 'Open video to resume listening'}
                aria-label={resumeSeconds > 0 ? `Resume from ${formatTimestamp(resumeSeconds)}` : 'Resume video'}
              >
                <Play size={12} weight="fill" className="size-3" aria-hidden="true" />
                <span>{resumeSeconds > 0 ? `Resume · ${formatTimestamp(resumeSeconds)}` : 'Resume'}</span>
              </a>
            </Button>
          ) : null}
          </div>

          <h1 className="session-source__title">{session.title || 'Untitled session'}</h1>

          <div className="session-pills" role="group" aria-label="Session context">
            {playlist ? (
              <Badge
                variant="outline"
                className={`${pillBaseClass} border-[var(--border-subtle)] bg-[var(--tile-cream)] text-[var(--text-primary)]`}
                title={`Playlist: ${playlist.title}`}
              >
                <BookOpen size={13} weight="duotone" className="size-[13px] text-[var(--accent)]" aria-hidden="true" />
                <span className="max-w-[240px] min-w-0 truncate">{playlist.title}</span>
              </Badge>
            ) : null}

            {sourceTypeLabel ? (
              <Badge
                variant="outline"
                className={`${pillBaseClass} border-[var(--border-subtle)] bg-[var(--tile-cream)] text-[var(--text-primary)]`}
                title={
                  isAudioOnlySource
                    ? 'Captured from audio only (no video frames)'
                    : 'Captured from a non-YouTube web page'
                }
              >
                {isAudioOnlySource ? (
                  <Microphone size={13} weight="duotone" className="size-[13px] text-[var(--accent)]" aria-hidden="true" />
                ) : (
                  <Globe size={13} weight="duotone" className="size-[13px] text-[var(--accent)]" aria-hidden="true" />
                )}
                <span>{sourceTypeLabel}</span>
              </Badge>
            ) : null}

            {visibleChapters.map((chapter, index) => (
              <Badge
                key={`${chapter.time}-${index}`}
                variant="outline"
                className={`${pillBaseClass} border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)]`}
                title={`Chapter at ${formatTimestamp(chapter.time)}: ${chapter.title}`}
              >
                <Clock size={13} className="size-[13px] text-[var(--text-tertiary)]" aria-hidden="true" />
                <span className="max-w-[190px] min-w-0 truncate">{chapter.title}</span>
              </Badge>
            ))}

            {hiddenChapterCount > 0 ? (
              <Badge
                variant="outline"
                className={`${pillBaseClass} border-[var(--border-subtle)] bg-transparent text-[var(--text-tertiary)]`}
                title={chapters
                  .slice(MAX_VISIBLE_CHAPTERS)
                  .map((chapter) => `${formatTimestamp(chapter.time)} ${chapter.title}`)
                  .join('\n')}
              >
                +{hiddenChapterCount} more {hiddenChapterCount === 1 ? 'chapter' : 'chapters'}
              </Badge>
            ) : null}

            {chapters.length === 0 && playlist ? (
              <Badge
                variant="outline"
                className={`${pillBaseClass} border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)]`}
              >
                Full video · no chapters
              </Badge>
            ) : null}

            {visibleConcepts.map((concept) => (
              <Badge
                key={`concept-${concept}`}
                variant="outline"
                className={`${pillBaseClass} border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)]`}
                title={`Concept: ${concept}`}
              >
                <Tag size={13} className="size-[13px] text-[var(--text-tertiary)]" aria-hidden="true" />
                <span className="max-w-[150px] min-w-0 truncate">{concept}</span>
              </Badge>
            ))}

            {hiddenConceptCount > 0 ? (
              <Badge
                variant="outline"
                className={`${pillBaseClass} border-[var(--border-subtle)] bg-transparent text-[var(--text-tertiary)]`}
                title={allConcepts.slice(MAX_VISIBLE_CONCEPTS).join('\n')}
              >
                +{hiddenConceptCount} more {hiddenConceptCount === 1 ? 'concept' : 'concepts'}
              </Badge>
            ) : null}

          </div>

          <div className="session-source__controls">
            <ToggleGroup
              type="single"
              value={mode}
              onValueChange={handleModeChange}
              disabled={savingMode}
              className="h-auto w-fit max-w-full flex-wrap gap-0.5 rounded-full bg-[var(--surface-subtle)] p-0.5"
              aria-label="Transcript mode"
              title="Transcript mode"
            >
              {TRANSCRIPT_MODE_OPTIONS.map((option) => (
                <ToggleGroupItem
                  key={option.value}
                  value={option.value}
                  aria-label={option.label}
                  title={option.description}
                  className="h-7 min-w-0 rounded-full border-0 bg-transparent px-3 py-0 text-[12px] leading-none font-medium whitespace-nowrap text-[var(--text-secondary)] shadow-none transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] data-[state=on]:bg-[var(--action-primary)] data-[state=on]:text-[var(--action-primary-fg)] data-[state=on]:hover:bg-[var(--action-primary-hover)] data-[state=on]:hover:text-[var(--action-primary-fg)]"
                >
                  {option.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>

            <Badge
              variant="outline"
              className="h-auto min-h-6 gap-1 border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11.5px] leading-none font-medium text-[var(--text-secondary)]"
              title={
                detectedRaw
                  ? `Spoken language detected from the transcript: ${detectedLabel} (${detectedRaw})`
                  : 'Spoken language is detected automatically once speech is transcribed'
              }
            >
              <Translate size={12} className="size-3 text-[var(--text-tertiary)]" aria-hidden="true" />
              <span>
                Detected:{' '}
                <ActionSwapBlurText value={detectedLabel || 'Auto'}>
                  {detectedLabel || 'Auto'}
                </ActionSwapBlurText>
              </span>
            </Badge>
          </div>
        </header>

        <Card
          role="region"
          className="session-summary mt-6 gap-0 overflow-hidden rounded-2xl border-[var(--border-default)] bg-[var(--surface-card)] py-0 shadow-none"
          aria-label="Concise summary"
        >
          <CardHeader className="flex flex-row items-center justify-between gap-2 px-[22px] pt-5 pb-0">
            <span className="inline-flex items-center gap-2.5 text-[15px] leading-snug font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
              <span
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--tile-cream)] text-[var(--accent)]"
                aria-hidden="true"
              >
                <Lightbulb size={16} weight="duotone" className="size-4" />
              </span>
              <span>Concise summary</span>
            </span>
            {hasSummary ? (
              <IconTip
                label={
                  canExpand ? (summaryExpanded ? 'Show less' : 'Show all') : 'Summary fits without expanding'
                }
                side="left"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={onToggleSummary}
                  disabled={!canExpand}
                  aria-expanded={canExpand ? summaryExpanded : undefined}
                  aria-controls="session-summary-body"
                  aria-label={summaryExpanded ? 'Collapse summary' : 'Expand summary'}
                  className="-mr-2 rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <ActionSwapBlurIcon value={summaryExpanded ? 'up' : 'down'} className="size-4">
                    {summaryExpanded ? (
                      <CaretUp size={16} weight="bold" className="size-4" aria-hidden="true" />
                    ) : (
                      <CaretDown size={16} weight="bold" className="size-4" aria-hidden="true" />
                    )}
                  </ActionSwapBlurIcon>
                </Button>
              </IconTip>
            ) : null}
          </CardHeader>

          <CardContent className="px-[22px] pt-3 pb-[14px]">
            {hasSummary ? (
              <div
                id="session-summary-body"
                className={`session-summary__body${summaryClipped ? ' is-collapsed is-clipped' : ''}`}
              >
                <RenderedMarkdown markdown={bundle.summaryMarkdown} />
              </div>
            ) : (
              <Empty className="items-start gap-1 border-0 p-0 text-left">
                <EmptyHeader className="max-w-none items-start gap-1 text-left">
                  <EmptyTitle className="text-[13px] font-medium text-[var(--text-primary)]">
                    No summary yet
                  </EmptyTitle>
                  <EmptyDescription className="text-[13px] leading-normal text-[var(--text-secondary)]">
                    Let a little audio buffer, then pause or generate a note.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}

            <div className="mt-3 flex min-h-7 items-center justify-between gap-2">
              {hasSummary && canExpand ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={onToggleSummary}
                  aria-expanded={summaryExpanded}
                  aria-controls="session-summary-body"
                  className="-ml-2 text-[12px] font-medium text-[var(--text-secondary)] underline-offset-[3px] hover:bg-transparent hover:text-[var(--text-primary)] hover:underline"
                >
                  {summaryExpanded ? 'Show less' : 'Show all'}
                </Button>
              ) : (
                <span aria-hidden="true" />
              )}
              {canEditInNotes ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={onEditInNotes}
                  className="-mr-2 gap-1.5 text-[12px] font-medium text-[var(--text-primary)] underline-offset-[3px] hover:bg-transparent hover:text-[var(--text-primary)] hover:underline"
                  title="Open the Notes tab and start typing your own notes"
                >
                  <NotePencil size={13} className="size-[13px]" aria-hidden="true" />
                  <span>Edit in notes</span>
                </Button>
              ) : null}
            </div>
          </CardContent>
        </Card>

        <section className="session-transcript" aria-label="Transcript">
          <div className="session-transcript__head">
            <h2 className="session-transcript__title">
              <TextReveal as="span" text="Transcript" stagger={0.025} blur={6} />
            </h2>
          </div>

          {transcript.length > 0 ? (
            <ItemGroup role="list" className="gap-3.5">
              {transcript.map((entry) => (
                <TranscriptRow key={entry.id} entry={entry} sessionUrl={safeUrl} />
              ))}
            </ItemGroup>
          ) : (
            <Empty className="rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--surface-inset)] px-[22px] py-8">
              <EmptyHeader className="gap-1.5">
                <EmptyMedia
                  variant="icon"
                  className="mb-1 size-11 rounded-[12px] bg-[var(--tile-cream)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-5"
                >
                  <NotePencil weight="duotone" />
                </EmptyMedia>
                <EmptyTitle className="font-serif text-[19px] leading-snug font-medium tracking-[-0.01em] text-[var(--text-primary)]">
                  No transcript yet
                </EmptyTitle>
                <EmptyDescription className="max-w-[46ch] text-[13px] leading-[1.6] text-[var(--text-secondary)] [&_strong]:font-semibold [&_strong]:text-[var(--text-primary)]">
                  Audio is recorded while the video plays. Pause the lecture, finish the video, or
                  press <strong>Generate Note Now</strong> in the side panel to write your notes.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </section>
      </div>
    </section>
  );
}
