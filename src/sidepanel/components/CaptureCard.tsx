import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowSquareOut,
  ArrowUpRight,
  Camera,
  CaretDown,
  Clock,
  Monitor,
  Play,
  Stop,
  WarningCircle,
} from '@phosphor-icons/react';
import { StreamingText } from '@/components/beautiful';
import { ActionSwapBlurText } from '@/components/beui/action-swap-blur';
import { DigitSwap } from '@/components/beui/digit-swap';
import { Loader } from '@/components/beui/loader';
import { Magnetic } from '@/components/beui/magnetic';
import { TextReveal } from '@/components/beui/text-reveal';
import { TextShimmer } from '@/components/beui/text-shimmer';
import { TaskList, type Task } from '@/components/rare/task-list';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { formatTimestamp } from '../../shared/format';
import { languageLabel } from '../../shared/settings';
import type { EngineSnapshot } from '../../shared/types';
import {
  getCardMode,
  getCardVideoInfo,
  isAttachedHere,
  isCapturableTabUrl,
  isYouTubeUrl,
  openWorkspaceSafe,
  type CurrentTab,
} from '../lib';
import type { PrimaryBusy } from '../useSidepanel';
import { IconSwap } from './IconSwap';

interface CaptureCardProps {
  tab: CurrentTab | null;
  snapshot: EngineSnapshot | null;
  primaryBusy: PrimaryBusy;
  frameBusy: boolean;
  onPrimary: () => void;
  onCaptureFrame: () => void;
  /** Compact language dropdowns (Audio & Notes). */
  controls?: ReactNode;
}

interface TranscriptLine {
  id: number;
  time: string;
  text: string;
}

const EASE = [0.22, 1, 0.36, 1] as const;

const SAVE_TASKS: Task[] = [
  { id: 'transcribe', label: 'Finishing transcript' },
  { id: 'notes', label: 'Writing notes' },
  { id: 'quiz', label: 'Creating Anki cards & quiz' },
];

export function CaptureCard({
  tab,
  snapshot,
  primaryBusy,
  frameBusy,
  onPrimary,
  onCaptureFrame,
  controls,
}: CaptureCardProps) {
  const reduce = useReducedMotion() ?? false;
  const rt = snapshot?.runtime ?? null;
  const currentTabId = tab?.id ?? null;
  const capturable = isCapturableTabUrl(tab?.url);
  const youTubeTab = capturable && isYouTubeUrl(tab?.url);

  const mode = getCardMode(rt, currentTabId);
  const attached = isAttachedHere(rt, currentTabId);
  const runtimeShown = rt !== null && mode !== 'other-idle' && snapshot !== null;
  const attachedRuntime = runtimeShown && attached && rt !== null;
  const isListening = attachedRuntime && rt.state === 'LISTENING';
  const isGenerating = runtimeShown && rt?.state === 'GENERATING';

  /* Identity — clean title + optional channel (never "Standalone video"). */
  const info = getCardVideoInfo(mode, rt, tab, capturable, youTubeTab);
  const otherLive = mode === 'other-live' && rt !== null;
  const otherTitle = rt?.video?.title.trim() || 'Active lecture';
  const rawChannel = info.channel.trim();
  const channelLabel = /^unknown channel$/i.test(rawChannel) ? '' : rawChannel;

  /* Video time positioned cleanly at top-left. */
  const hasDuration =
    runtimeShown && rt !== null && rt.video !== null && rt.duration > 0;
  const currentTimeText = hasDuration
    ? `${formatTimestamp(rt.currentTime)} / ${formatTimestamp(rt.duration)}`
    : runtimeShown && rt !== null && rt.currentTime > 0
      ? formatTimestamp(rt.currentTime)
      : '0:00';

  /* Rolling transcript accumulator so "Read more" expands smoothly to show all lines. */
  const sessionId = runtimeShown && rt ? rt.sessionId : null;
  const latestRaw =
    runtimeShown && rt && rt.captureAttached && typeof rt.latestTranscript === 'string'
      ? rt.latestTranscript.trim()
      : '';
  const detectedLanguageCode =
    runtimeShown && rt && rt.captureAttached && typeof rt.detectedLanguage === 'string'
      ? rt.detectedLanguage.trim()
      : '';
  const detectedLanguage = detectedLanguageCode ? languageLabel(detectedLanguageCode) : '';

  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [expanded, setExpanded] = useState(false);
  const nextIdRef = useRef(1);
  const lastSessionRef = useRef<string | null>(null);
  const lastTextRef = useRef('');

  useEffect(() => {
    if (sessionId !== lastSessionRef.current) {
      lastSessionRef.current = sessionId;
      lastTextRef.current = '';
      setLines([]);
      setExpanded(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!latestRaw || latestRaw === lastTextRef.current) return;
    lastTextRef.current = latestRaw;
    const stamp =
      rt && rt.currentTime > 0 ? formatTimestamp(rt.currentTime) : '';
    const id = nextIdRef.current++;
    setLines((prev) => {
      if (prev.length > 0 && prev[prev.length - 1]?.text === latestRaw) return prev;
      return [...prev, { id, time: stamp, text: latestRaw }];
    });
  }, [latestRaw, rt]);

  const latestLine = lines[lines.length - 1] ?? null;
  const earlierLines = lines.slice(0, -1);
  const showTranscriptArea = attachedRuntime || lines.length > 0;

  /* Last error — never swallow real errors. */
  const lastError =
    runtimeShown && rt && typeof rt.lastError === 'string' ? rt.lastError.trim() : '';

  /* Primary button. */
  let blockedReason = '';
  if (!attached) {
    if (tab === null) blockedReason = 'Checking active tab…';
    else if (currentTabId === null) blockedReason = 'No active tab';
    else if (!capturable) blockedReason = 'Open a video page';
  }
  const primaryDisabled = primaryBusy !== null || (!attached && blockedReason !== '');
  const primaryLabel =
    primaryBusy === 'stop'
      ? 'Saving…'
      : primaryBusy === 'start'
        ? 'Starting…'
        : attached
          ? 'Stop & Save'
          : 'Start Listening';
  const primaryIconState = primaryBusy !== null ? 'c' : attached ? 'b' : 'a';

  return (
    <motion.section
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10 }}
      animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
      transition={{ duration: reduce ? 0.14 : 0.28, ease: EASE }}
      aria-label="Live session"
      className="flex min-w-0 flex-1 flex-col gap-4"
    >
      {/* Top row: Video time (top-left) + minimal live dot */}
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-card px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] tabular-nums">
          <Clock weight="duotone" className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <DigitSwap value={currentTimeText} direction="up" className="leading-none" />
        </span>

        {isListening ? (
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--accent)]">
            <span className="size-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
            <span className="t-shimmer" data-text="Listening">
              Listening
            </span>
          </span>
        ) : null}
      </div>

      {/* Video title */}
      <header className="min-w-0 space-y-1">
        <h1
          className="line-clamp-2 font-serif text-[21px] leading-[1.22] font-medium tracking-[-0.02em] text-foreground break-words"
          title={info.title}
        >
          <TextReveal key={info.title} as="span" text={info.title} stagger={0.02} blur={4} />
        </h1>
        {channelLabel ? (
          <p className="truncate text-[12.5px] text-muted-foreground">{channelLabel}</p>
        ) : null}
      </header>

      {/* Compact language dropdowns */}
      {controls ? <div className="min-w-0">{controls}</div> : null}

      {/* Other-tab notice when applicable */}
      {otherLive ? (
        <Alert className="gap-1 rounded-xl border-[var(--border-default)] bg-card px-3 py-2.5">
          <Monitor weight="duotone" aria-hidden="true" className="text-muted-foreground" />
          <AlertTitle className="text-[12.5px] font-semibold">Listening on another tab</AlertTitle>
          <AlertDescription className="text-[12px] break-words">{otherTitle}</AlertDescription>
        </Alert>
      ) : null}

      {/* Live transcript — fills remaining space; "Read more" smoothly expands earlier lines */}
      <AnimatePresence initial={false}>
        {showTranscriptArea ? (
          <motion.div
            key="transcript-box"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8, filter: 'blur(2px)' }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6, filter: 'blur(2px)' }}
            transition={{ duration: reduce ? 0.14 : 0.28, ease: EASE }}
            className="t-acc flex min-h-0 min-w-0 flex-1 flex-col rounded-2xl border border-[var(--border-subtle)] bg-card"
            data-open={expanded ? 'true' : 'false'}
            data-tour="live-transcript"
          >
            <div className="flex items-center justify-between gap-2 px-3.5 pt-3 pb-2">
              <span className="truncate text-[11.5px] font-medium text-muted-foreground">
                Transcript{detectedLanguage ? ` · ${detectedLanguage}` : ''}
              </span>
              {lines.length > 1 ? (
                <button
                  type="button"
                  onClick={() => setExpanded((v) => !v)}
                  aria-expanded={expanded}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-foreground transition-colors hover:bg-[var(--surface-hover)]"
                >
                  <span>{expanded ? 'Show less' : 'Read more'}</span>
                  <CaretDown weight="bold" className="t-acc-chevron size-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {/* Expanded earlier transcript (unfurls above the latest line in chronological order) */}
            <div className="t-acc-panel">
              <div className="t-acc-panel-inner">
                {earlierLines.length > 0 ? (
                  <div className="max-h-56 space-y-2 overflow-y-auto px-3.5 pb-2.5">
                    {earlierLines.map((line) => (
                      <div
                        key={line.id}
                        className="flex gap-2.5 text-[12.5px] leading-[1.6] text-[var(--text-secondary)]"
                      >
                        {line.time ? (
                          <span className="shrink-0 pt-0.5 text-[10.5px] font-medium text-muted-foreground tabular-nums">
                            {line.time}
                          </span>
                        ) : null}
                        <span className="min-w-0 flex-1 break-words">{line.text}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            {/* Latest transcript line with smooth StreamingText reveal */}
            <div className={earlierLines.length > 0 && expanded ? 'border-t border-[var(--border-subtle)] px-3.5 py-3' : 'px-3.5 pb-3'}>
              {latestLine ? (
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={latestLine.id}
                    initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6, filter: 'blur(2px)' }}
                    animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
                    exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4, filter: 'blur(2px)' }}
                    transition={{ duration: reduce ? 0.12 : 0.24, ease: EASE }}
                    className="flex gap-2.5 text-[13px] leading-[1.6] text-foreground"
                  >
                    {latestLine.time ? (
                      <span className="shrink-0 pt-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                        {latestLine.time}
                      </span>
                    ) : null}
                    <StreamingText
                      text={latestLine.text}
                      active={isListening}
                      className="min-w-0 flex-1 gap-0 [&_p]:text-[13px] [&_p]:leading-[1.6] [&_p]:break-words"
                    />
                  </motion.div>
                </AnimatePresence>
              ) : (
                <TextShimmer duration={2.2} className="text-[12.5px] text-muted-foreground">
                  Listening for speech…
                </TextShimmer>
              )}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Finishing state when Stop & Save is generating notes */}
      <AnimatePresence initial={false}>
        {isGenerating ? (
          <motion.div
            key="generating"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8, filter: 'blur(2px)' }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{ duration: reduce ? 0.14 : 0.24, ease: EASE }}
            className="flex flex-col gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-card p-3.5"
            role="status"
            aria-label="Saving session"
          >
            <div className="flex items-center gap-2">
              <Loader variant="dot-matrix" size={14} label="Saving" className="shrink-0 text-foreground" />
              <TextShimmer duration={2.2} className="text-[12.5px] font-medium text-foreground">
                Saving your session…
              </TextShimmer>
            </div>
            <div inert className="select-none">
              <TaskList tasks={SAVE_TASKS} size="sm" accent="var(--accent)" />
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Error feedback (never swallow real errors) */}
      {lastError ? (
        <motion.div
          key={lastError}
          initial={{ opacity: 0, x: 0 }}
          animate={{ opacity: 1, x: reduce ? 0 : [0, -4, 4, -2, 0] }}
          transition={{ duration: 0.34, ease: EASE }}
        >
          <Alert
            variant="destructive"
            role="status"
            className="gap-1 rounded-xl border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2.5"
          >
            <WarningCircle weight="fill" aria-hidden="true" />
            <AlertTitle className="text-[12.5px] font-semibold">Something went wrong</AlertTitle>
            <AlertDescription className="text-[12px] leading-snug break-words">{lastError}</AlertDescription>
          </Alert>
        </motion.div>
      ) : null}

      {/* Actions pinned cleanly at bottom */}
      <div className="mt-auto flex flex-col gap-2 pt-2">
        <Magnetic strength={0.14} className="w-full">
          <Button
            type="button"
            variant="default"
            size="lg"
            className="h-11 w-full rounded-full"
            onClick={onPrimary}
            disabled={primaryDisabled}
            aria-busy={primaryBusy !== null}
            data-tour="capture-primary-btn"
            title={blockedReason || primaryLabel}
          >
            <IconSwap
              className="text-[16px]"
              state={primaryIconState}
              a={<Play weight="fill" className="size-4" />}
              b={<Stop weight="fill" className="size-3.5" />}
              c={<Spinner className="size-4" />}
            />
            <ActionSwapBlurText value={primaryLabel}>{primaryLabel}</ActionSwapBlurText>
          </Button>
        </Magnetic>

        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 w-full min-w-0 rounded-full px-3 text-[12px]"
            onClick={onCaptureFrame}
            disabled={frameBusy || !attached}
            aria-busy={frameBusy}
            title={attached ? 'Save the current frame' : 'Start listening first'}
          >
            {frameBusy ? (
              <Spinner className="size-3.5" aria-hidden="true" />
            ) : (
              <Camera weight="duotone" className="size-3.5" aria-hidden="true" />
            )}
            <ActionSwapBlurText value={frameBusy ? 'busy' : 'idle'}>
              {frameBusy ? 'Saving…' : 'Capture Frame'}
            </ActionSwapBlurText>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="t-learn h-9 w-full min-w-0 rounded-full px-3 text-[12px]"
            onClick={() => openWorkspaceSafe()}
            title="Open Workspace"
          >
            <ArrowSquareOut weight="bold" className="size-3.5" aria-hidden="true" />
            <span>Workspace</span>
            <ArrowUpRight weight="bold" className="t-learn-chevron size-3 text-muted-foreground" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </motion.section>
  );
}
