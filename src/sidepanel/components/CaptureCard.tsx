import { useEffect, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowSquareOut,
  ArrowUpRight,
  Camera,
  Clock,
  ClosedCaptioning,
  Info,
  Monitor,
  Notebook,
  Sparkle,
  Stop,
  Timer,
  Waveform,
  WarningCircle,
  X,
  Play,
} from '@phosphor-icons/react';
import { AgentAvatar, StreamingText, ThinkingTrace, type ThinkingStep } from '@/components/beautiful';
import { ActionSwapBlurText } from '@/components/beui/action-swap-blur';
import { DigitSwap } from '@/components/beui/digit-swap';
import { DynamicIsland, DynamicIslandView } from '@/components/beui/dynamic-island';
import { Loader } from '@/components/beui/loader';
import { Magnetic } from '@/components/beui/magnetic';
import { TextShimmer } from '@/components/beui/text-shimmer';
import { AiStatus } from '@/components/rare/ai-status';
import { AnimatedCounter } from '@/components/rare/animated-counter';
import { GlowOrb, type GlowOrbState } from '@/components/rare/glow-orb';
import { TaskList, type Task } from '@/components/rare/task-list';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item';
import { Progress } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { formatDurationWords, formatTimestamp } from '../../shared/format';
import { languageLabel } from '../../shared/settings';
import type { EngineSnapshot, EngineState } from '../../shared/types';
import {
  getCardMode,
  getCardVideoInfo,
  getDisplayState,
  getHintText,
  isAttachedHere,
  isCapturableTabUrl,
  isYouTubeUrl,
  openWorkspaceSafe,
  type CurrentTab,
} from '../lib';
import type { PrimaryBusy } from '../useSidepanel';
import { IconSwap } from './IconSwap';
import { StatusBadge } from './StatusBadge';

interface CaptureCardProps {
  tab: CurrentTab | null;
  snapshot: EngineSnapshot | null;
  /** serverTime − Date.now() at the moment the snapshot arrived; corrects for clock skew. */
  clockOffset: number;
  primaryBusy: PrimaryBusy;
  frameBusy: boolean;
  generateBusy: boolean;
  cancelBusy: boolean;
  onPrimary: () => void;
  onCaptureFrame: () => void;
  onGenerateNow: () => void;
  onCancelPendingFlush: () => void;
  /** Audio-handling and note-language pills, rendered at the top of the card body. */
  controls?: ReactNode;
}

/** Re-renders every `intervalMs` while `active`, so countdowns / elapsed timers tick live. */
function useCountdownTick(active: boolean, intervalMs = 250): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}

const PANEL_EASE = [0.22, 1, 0.36, 1] as const;

const METRIC_LABEL_CLASS = 'w-full truncate text-[11px] leading-snug font-medium text-muted-foreground';
const METRIC_VALUE_CLASS =
  'w-full truncate text-[13px] leading-snug font-semibold text-foreground tabular-nums max-[340px]:text-[12px] max-[310px]:text-[11.5px] max-[310px]:tracking-[-0.02em]';
const METRIC_TILE_CLASS =
  'min-w-0 flex-col items-start gap-0.5 rounded-xl border-[var(--border-subtle)] bg-[var(--surface-inset)] p-2 max-[310px]:px-1.5';

/* Warm pastel orb palette (keeps the GlowOrb's white marble core on-brand). */
const ORB_COLORS = ['#ffb56b', '#ffd98a', '#ff9fb2'];
const ORB_RIM = '#e8834f';

/** Rare UI AiStatus states mapped from the engine state (labels are our domain copy). */
const AI_STATES: Record<string, { label: string; active: boolean }> = {
  loading: { label: 'Checking engine', active: true },
  idle: { label: 'Standby', active: false },
  armed: { label: 'Armed — press play', active: false },
  researching: { label: 'Listening along', active: true },
  thinking: { label: 'Paused — holding buffer', active: true },
  writing: { label: 'Drafting note', active: true },
  done: { label: 'Note saved', active: false },
};

function aiStatusFor(state: EngineState): string {
  switch (state) {
    case 'LISTENING':
      return 'researching';
    case 'ARMED':
      return 'armed';
    case 'PAUSED_BUFFERING':
    case 'AD_PAUSED':
      return 'thinking';
    case 'GENERATING':
      return 'writing';
    case 'SAVED':
      return 'done';
    case 'IDLE':
    default:
      return 'idle';
  }
}

function orbStateFor(state: EngineState, loading: boolean): GlowOrbState {
  if (loading) return 'idle';
  switch (state) {
    case 'LISTENING':
      return 'listening';
    case 'PAUSED_BUFFERING':
    case 'AD_PAUSED':
    case 'GENERATING':
      return 'thinking';
    default:
      return 'idle';
  }
}

function HintIcon({ state }: { state: EngineState }) {
  const className = 'mt-0.5 size-3.5 shrink-0 text-muted-foreground';
  switch (state) {
    case 'GENERATING':
      return <Sparkle weight="fill" className={cn(className, 'animate-pulse text-[var(--accent)]')} aria-hidden="true" />;
    case 'LISTENING':
      return <Waveform weight="bold" className={cn(className, 'animate-pulse text-[var(--success)]')} aria-hidden="true" />;
    case 'ARMED':
    case 'SAVED':
      return <Waveform weight="duotone" className={className} aria-hidden="true" />;
    case 'PAUSED_BUFFERING':
    case 'AD_PAUSED':
      return <Clock weight="duotone" className={className} aria-hidden="true" />;
    case 'IDLE':
    default:
      return <Info weight="duotone" className={className} aria-hidden="true" />;
  }
}

/** transitions.dev text-states-swap: hint copy slides/blurs out and in when the engine state changes. */
function HintLine({ text }: { text: string }) {
  const reduce = useReducedMotion() ?? false;
  const swap = { duration: reduce ? 0.01 : 0.15, ease: PANEL_EASE };
  return (
    <span className="relative block min-w-0">
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={text}
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4, filter: 'blur(2px)' }}
          animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4, filter: 'blur(2px)' }}
          transition={swap}
          className="block break-words"
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

export function CaptureCard({
  tab,
  snapshot,
  clockOffset,
  primaryBusy,
  frameBusy,
  generateBusy,
  cancelBusy,
  onPrimary,
  onCaptureFrame,
  onGenerateNow,
  onCancelPendingFlush,
  controls,
}: CaptureCardProps) {
  const reduce = useReducedMotion() ?? false;
  const rt = snapshot?.runtime ?? null;
  const currentTabId = tab?.id ?? null;
  const capturable = isCapturableTabUrl(tab?.url);
  const youTubeTab = capturable && isYouTubeUrl(tab?.url);

  const mode = getCardMode(rt, currentTabId);
  const displayState = getDisplayState(mode, rt);
  const attached = isAttachedHere(rt, currentTabId);
  const runtimeShown = rt !== null && mode !== 'other-idle' && snapshot !== null;
  const loading = snapshot === null || (tab === null && !runtimeShown);

  /* Pause controls only apply to a capture attached to this tab. */
  const attachedRuntime = runtimeShown && attached && rt !== null;
  const pauseDeadline = attachedRuntime && rt.state === 'PAUSED_BUFFERING' ? rt.pauseDeadline : null;
  const countdownActive = pauseDeadline !== null;
  const manualPause = attachedRuntime && rt.state === 'PAUSED_BUFFERING' && rt.pauseDeadline === null;
  const liveTimerActive = attachedRuntime && rt.state === 'LISTENING' && rt.startedAt !== null;
  const tickNow = useCountdownTick(countdownActive || liveTimerActive);

  /* Identity. */
  const info = getCardVideoInfo(mode, rt, tab, capturable, youTubeTab);
  const otherLive = mode === 'other-live' && rt !== null;
  const otherTitle = rt?.video?.title.trim() || 'Unknown video';
  const contextLabel = runtimeShown && rt?.captureAttached ? (attached ? 'On this tab' : otherLive ? 'On another tab' : null) : null;
  const metaParts = [info.channel, info.playlistTitle ?? (info.showStandalone ? 'Standalone video' : '')].filter(
    (part): part is string => part !== '',
  );
  const metaLabel = metaParts.join(' · ');

  /* Metrics. */
  const metricsAvailable =
    runtimeShown && rt !== null && (rt.sessionId !== null || rt.captureAttached || rt.state !== 'IDLE');
  const chunksLabel = metricsAvailable && rt ? String(rt.chunkCount) : '—';
  const bufferedLabel = metricsAvailable && rt ? formatDurationWords(rt.bufferedSeconds) : '—';
  const bufferedTitle = metricsAvailable && rt ? `${formatTimestamp(rt.bufferedSeconds)} of buffered audio` : bufferedLabel;
  const timeLabel =
    metricsAvailable && rt && rt.video !== null && rt.duration > 0
      ? `${formatTimestamp(rt.currentTime)} / ${formatTimestamp(rt.duration)}`
      : '—';
  const noteVersion = runtimeShown && rt && rt.latestNoteVersion !== null ? rt.latestNoteVersion : null;

  /* Hint line + pause countdown. */
  const hintState: EngineState = mode === 'other-idle' ? 'IDLE' : (rt?.state ?? 'IDLE');
  const hintText = getHintText(mode, rt, capturable);
  const pauseTotalMs = rt?.pauseThresholdSeconds === 60 ? 60_000 : 30_000;
  const pauseRemainingMs = pauseDeadline !== null ? Math.max(0, pauseDeadline - (tickNow + clockOffset)) : 0;
  const pauseRemainingSeconds = Math.ceil(pauseRemainingMs / 1000);
  const autoDraftProgress = Math.min(100, Math.max(0, (pauseRemainingMs / pauseTotalMs) * 100));

  /* Dynamic-island summary: state, live timer / countdown, chunks. */
  const [islandOpen, setIslandOpen] = useState(false);
  const aiKey = loading ? 'loading' : aiStatusFor(hintState);
  const orbState = orbStateFor(hintState, loading);
  const elapsedSeconds =
    attachedRuntime && rt?.startedAt != null
      ? Math.max(0, Math.floor((tickNow + clockOffset - rt.startedAt) / 1000))
      : null;
  const islandTimer = countdownActive
    ? `${pauseRemainingSeconds}s`
    : elapsedSeconds !== null
      ? formatTimestamp(elapsedSeconds)
      : metricsAvailable && rt && rt.currentTime > 0
        ? formatTimestamp(rt.currentTime)
        : '--:--';
  const islandChunks = metricsAvailable && rt ? `${rt.chunkCount} chunk${rt.chunkCount === 1 ? '' : 's'}` : 'No chunks';
  const islandStateLabel = loading ? 'LOADING' : (AI_STATES[aiKey]?.label ?? 'Standby');

  /* Rolling transcript preview (only for a session that is attached). */
  const showTranscript = runtimeShown && rt !== null && rt.sessionId !== null && rt.captureAttached;
  const latestTranscript = showTranscript && typeof rt.latestTranscript === 'string' ? rt.latestTranscript.trim() : '';
  const detectedLanguageCode =
    showTranscript && typeof rt.detectedLanguage === 'string' ? rt.detectedLanguage.trim() : '';
  const detectedLanguage = detectedLanguageCode ? languageLabel(detectedLanguageCode) : '';
  const transcriptStreaming = attachedRuntime && rt.state === 'LISTENING';

  /* Last error for the runtime on display. */
  const lastError = runtimeShown && rt && typeof rt.lastError === 'string' ? rt.lastError.trim() : '';

  /* Primary action. */
  let blockedReason = '';
  if (!attached) {
    if (tab === null) blockedReason = 'Checking the active tab…';
    else if (currentTabId === null) blockedReason = 'No active tab';
    else if (!capturable) blockedReason = 'Open a video page';
  }
  const primaryDisabled = primaryBusy !== null || (!attached && blockedReason !== '');
  const primaryLabel =
    primaryBusy === 'stop'
      ? 'Stopping & saving…'
      : primaryBusy === 'start'
        ? 'Starting…'
        : attached
          ? 'Stop & Save'
          : 'Start Listening';
  const primaryIconState = primaryBusy !== null ? 'c' : attached ? 'b' : 'a';
  const primaryTitle = attached
    ? 'Stop capture and save the session to your library'
    : blockedReason || 'Start buffering audio and capturing frames for this tab';

  /* Secondary actions: only for a capture attached to this tab. */
  const generatingActive = runtimeShown && rt?.state === 'GENERATING';
  const generateIsBusy = generateBusy || generatingActive;
  const notAttachedHint = 'Start listening on this tab first';

  /* Beautiful-UI ThinkingTrace steps while listening / armed (never fakes completion). */
  const showListeningTrace = attachedRuntime && (rt.state === 'LISTENING' || rt.state === 'ARMED');
  const autoDraftNote =
    rt && rt.pauseThresholdSeconds === 'manual'
      ? 'Manual — use Generate Note when ready'
      : rt
        ? `Drafts after a ${rt.pauseThresholdSeconds}s pause`
        : '';
  const listeningSteps: ThinkingStep[] = attachedRuntime
    ? [
        {
          id: 'buffer',
          label: 'Buffered audio',
          detail: rt.bufferedSeconds > 0 ? `${formatDurationWords(rt.bufferedSeconds)} captured` : 'Waiting for playback audio',
          state: rt.bufferedSeconds > 0 ? 'done' : rt.state === 'LISTENING' ? 'active' : 'pending',
        },
        {
          id: 'transcribe',
          label: 'Rolling transcription',
          detail: rt.chunkCount > 0 ? `${rt.chunkCount} chunk${rt.chunkCount === 1 ? '' : 's'} transcribed` : 'Starts with the first chunk',
          /* While listening this step is continuously active, so it stays the trace summary. */
          state: rt.state === 'LISTENING' ? 'active' : rt.chunkCount > 0 ? 'done' : 'pending',
        },
        { id: 'filter', label: 'Filter key moments', detail: 'Runs when a draft is triggered', state: 'pending' },
        { id: 'draft', label: 'Draft note', detail: autoDraftNote, state: 'pending' },
      ]
    : [];

  /*
   * Rare UI TaskList pipeline while GENERATING. Nothing is pre-ticked: the
   * snapshot does not report per-stage completion, so we never fake progress.
   */
  const pipelineTasks: Task[] = [
    { id: 'transcribe', label: 'Transcribe buffered audio' },
    { id: 'moments', label: 'Filter key moments' },
    { id: 'frames', label: 'Read captured frames' },
    { id: 'draft', label: 'Draft the note' },
    { id: 'quiz', label: 'Update the review quiz' },
  ];

  return (
    <Card
      className="min-w-0 gap-4 rounded-2xl border-[var(--border-default)] shadow-none"
      aria-label="Live capture"
    >
      <CardHeader className="gap-1.5 px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
          <StatusBadge state={displayState} loading={loading} />
          {contextLabel ? <span className="text-[11.5px] text-muted-foreground">{contextLabel}</span> : null}
          {noteVersion !== null ? (
            <Badge
              variant="outline"
              className="ml-auto h-[22px] border-[var(--border-default)] bg-[var(--surface-card)] px-2 text-[11px] font-medium text-muted-foreground"
              title={`Latest draft note: version ${noteVersion}`}
            >
              <Notebook weight="duotone" aria-hidden="true" />
              <span>v{noteVersion} draft</span>
            </Badge>
          ) : null}
        </div>
        <CardTitle
          className="line-clamp-2 pt-0.5 text-[17px] leading-snug font-semibold tracking-[-0.01em] break-words"
          title={info.title}
        >
          {info.title}
        </CardTitle>
        {metaLabel ? (
          <CardDescription className="line-clamp-2 text-[12.5px] leading-relaxed break-words" title={metaLabel}>
            {metaLabel}
          </CardDescription>
        ) : null}

        {/* Rare UI GlowOrb + beUI DynamicIsland: ambient capture state at a glance, expandable for state / timer / chunks. */}
        <div className="flex min-w-0 flex-wrap items-center gap-2 pt-1.5">
          <GlowOrb
            state={orbState}
            size={44}
            colors={ORB_COLORS}
            rim={ORB_RIM}
            aria-hidden="true"
            className="shrink-0"
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto min-w-0 rounded-full p-0 hover:bg-transparent"
            onClick={() => setIslandOpen((open) => !open)}
            onMouseEnter={() => setIslandOpen(true)}
            onMouseLeave={() => setIslandOpen(false)}
            onFocus={() => setIslandOpen(true)}
            onBlur={() => setIslandOpen(false)}
            aria-expanded={islandOpen}
            aria-label={`Capture details: ${islandStateLabel}, ${islandTimer}, ${islandChunks}`}
            title="Capture details — hover or press to expand"
          >
            <DynamicIsland
              view={islandOpen ? 'details' : null}
              compact={
                <>
                  <Waveform size={13} weight="bold" aria-hidden="true" />
                  <span className="tabular-nums">{islandTimer}</span>
                  <span className="opacity-50" aria-hidden="true">
                    ·
                  </span>
                  <span className="tabular-nums">
                    {metricsAvailable && rt ? `${rt.chunkCount} ch` : '—'}
                  </span>
                </>
              }
              className="pointer-events-none"
            >
              <DynamicIslandView
                id="details"
                className="min-w-[172px] flex-col items-start justify-start gap-0.5 px-4 py-2.5 text-left"
              >
                <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] uppercase">
                  <Waveform size={12} weight="bold" aria-hidden="true" />
                  {islandStateLabel}
                </span>
                <span className="flex items-center gap-1.5 text-[11.5px] tabular-nums opacity-80">
                  <Timer size={12} weight="duotone" aria-hidden="true" />
                  {islandTimer}
                  <span className="opacity-50" aria-hidden="true">
                    ·
                  </span>
                  {islandChunks}
                </span>
              </DynamicIslandView>
            </DynamicIsland>
          </Button>
        </div>
      </CardHeader>

      <CardContent className="flex min-w-0 flex-col gap-3 px-5">
        {controls ? <div className="min-w-0">{controls}</div> : null}

        {otherLive ? (
          <Alert className="gap-1 rounded-xl border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2.5">
            <Monitor weight="duotone" aria-hidden="true" className="text-muted-foreground" />
            <AlertTitle className="text-[13px] font-semibold">Listening on another tab</AlertTitle>
            <AlertDescription className="text-[12.5px] break-words">{otherTitle}</AlertDescription>
          </Alert>
        ) : null}

        <ItemGroup
          className="grid grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)_minmax(0,1.45fr)] gap-2"
          aria-label="Live capture metrics"
        >
          <Item variant="outline" size="xs" role="listitem" className={METRIC_TILE_CLASS}>
            <ItemTitle className={METRIC_LABEL_CLASS}>Chunks</ItemTitle>
            <ItemDescription className={METRIC_VALUE_CLASS} title={chunksLabel}>
              {/* Rare UI AnimatedCounter: digits roll when chunks arrive. */}
              {metricsAvailable && rt ? (
                <AnimatedCounter value={rt.chunkCount} duration={0.55} className="font-semibold text-foreground" />
              ) : (
                '—'
              )}
            </ItemDescription>
          </Item>
          <Item variant="outline" size="xs" role="listitem" className={METRIC_TILE_CLASS}>
            <ItemTitle className={METRIC_LABEL_CLASS}>Buffered</ItemTitle>
            <ItemDescription className={METRIC_VALUE_CLASS} title={bufferedTitle}>
              {/* beUI DigitSwap: buffered duration glyphs roll with tabular slots. */}
              {metricsAvailable && rt ? (
                <DigitSwap value={bufferedLabel} className="font-semibold" />
              ) : (
                bufferedLabel
              )}
            </ItemDescription>
          </Item>
          <Item variant="outline" size="xs" role="listitem" className={METRIC_TILE_CLASS}>
            <ItemTitle className={METRIC_LABEL_CLASS}>Video time</ItemTitle>
            <ItemDescription className={METRIC_VALUE_CLASS} title={timeLabel}>
              {timeLabel}
            </ItemDescription>
          </Item>
        </ItemGroup>

        {showListeningTrace ? (
          <ThinkingTrace
            title="Live capture"
            steps={listeningSteps}
            defaultOpen={false}
            className="min-w-0 bg-[var(--surface-inset)] [&_button>span:nth-child(2)]:shrink-0 [&_button>span:nth-child(2)]:whitespace-nowrap [&_button>span:nth-child(3)]:min-w-0 [&_button>span:nth-child(3)]:truncate"
          />
        ) : null}

        {generatingActive ? (
          <div
            className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3"
            role="group"
            aria-label="Drafting note"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Loader variant="dot-matrix" size={16} label="Drafting note" className="shrink-0 text-foreground" />
              <TextShimmer duration={2.2} className="text-[13px] leading-snug font-medium text-foreground">
                Drafting note…
              </TextShimmer>
              <AgentAvatar name="Benchmate" size={22} thinking className="ml-auto" />
            </div>
            <div inert aria-label="Drafting pipeline (progress reported by the engine)" className="min-w-0 select-none">
              <TaskList tasks={pipelineTasks} size="sm" accent="var(--accent)" />
            </div>
          </div>
        ) : null}

        {showTranscript ? (
          <Item
            variant="muted"
            size="sm"
            className="min-w-0 gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2.5"
          >
            <ItemMedia
              variant="icon"
              className="size-8 rounded-xl bg-[var(--tile-butter)] text-[var(--tile-icon)]"
              aria-hidden="true"
            >
              <ClosedCaptioning weight="duotone" className="size-4" />
            </ItemMedia>
            <ItemContent className="min-w-0 gap-0.5">
              <ItemTitle className="w-full min-w-0 text-[11px] font-medium text-muted-foreground">
                <span className="truncate">
                  Live transcript{detectedLanguage ? ` · ${detectedLanguage}` : ''}
                </span>
              </ItemTitle>
              {latestTranscript ? (
                /* Beautiful UI StreamingText: the rolling preview reveals word by word as new chunks land. */
                <StreamingText
                  text={latestTranscript}
                  active={transcriptStreaming}
                  className="min-w-0 gap-0 [&_p]:line-clamp-2 [&_p]:text-[13px] [&_p]:leading-snug! [&_p]:break-words"
                />
              ) : (
                <ItemDescription
                  className="line-clamp-2 text-[13px] leading-snug break-words text-muted-foreground italic"
                  title={undefined}
                >
                  {rt?.state === 'LISTENING' ? (
                    <TextShimmer duration={2.2} className="not-italic">
                      Waiting for first transcript chunk…
                    </TextShimmer>
                  ) : (
                    'No transcript yet'
                  )}
                </ItemDescription>
              )}
            </ItemContent>
          </Item>
        ) : null}

        {/* Rare UI AiStatus + transitions.dev text-states-swap hint line */}
        <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <AiStatus
              state={aiKey}
              states={AI_STATES}
              timer={false}
              className="h-6 min-w-0 max-w-full overflow-hidden text-[13px] text-foreground"
            />
            {hintState === 'GENERATING' ? (
              <Loader
                variant="dots"
                size={10}
                label="Generating"
                className="ml-auto shrink-0 text-muted-foreground"
              />
            ) : null}
          </div>
          <p className="flex items-start gap-2 text-[12.5px] leading-snug text-muted-foreground">
            <HintIcon state={hintState} />
            <span className="min-w-0 flex-1 break-words">
              {hintState === 'GENERATING' ? (
                <TextShimmer duration={2.2} className="text-[12.5px] leading-snug font-medium">
                  {hintText}
                </TextShimmer>
              ) : (
                <HintLine text={hintText} />
              )}
            </span>
          </p>
        </div>

        {countdownActive && pauseDeadline !== null ? (
          <Alert
            role="group"
            aria-label="Pending auto-draft"
            className="gap-2 rounded-xl border-[var(--warning-border)] bg-[var(--tile-butter)] px-3 py-3 [&>svg]:text-[var(--warning)]"
          >
            <Clock weight="duotone" aria-hidden="true" />
            <AlertTitle className="text-[13px] font-semibold text-foreground">
              Auto-draft in{' '}
              <DigitSwap value={pauseRemainingSeconds} className="align-baseline font-semibold tabular-nums" />s
            </AlertTitle>
            <AlertDescription className="flex flex-col gap-2 text-[var(--text-secondary)]">
              <Progress
                value={autoDraftProgress}
                aria-label="Time until auto-draft"
                className="h-1.5 bg-[var(--warning-border)] [&_[data-slot=progress-indicator]]:bg-[var(--accent)]"
              />
            </AlertDescription>
            <ButtonGroup
              className="col-span-2 mt-1 w-full gap-2 [&>*:not(:first-child)]:rounded-l-full! [&>*:not(:first-child)]:border-l! [&>*:not(:last-child)]:rounded-r-full! [&>[data-slot]:not(:has(~[data-slot]))]:rounded-r-full!"
              aria-label="Pending auto-draft actions"
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9"
                onClick={onCancelPendingFlush}
                disabled={cancelBusy || generateIsBusy}
                aria-busy={cancelBusy}
                title="Cancel the pending auto-draft and keep the buffered audio"
              >
                <IconSwap
                  className="text-[13px]"
                  state={cancelBusy ? 'c' : 'a'}
                  a={<X weight="bold" className="size-3.5" />}
                  b={null}
                  c={<Spinner className="size-3.5" />}
                />
                <span>Cancel</span>
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                className="h-9 flex-1"
                onClick={onGenerateNow}
                disabled={generateIsBusy || cancelBusy}
                aria-busy={generateIsBusy}
                title="Draft the note from the buffered audio right now"
              >
                {generateIsBusy ? (
                  <Spinner className="size-3.5" aria-hidden="true" />
                ) : (
                  <Sparkle weight="fill" className="size-3.5" aria-hidden="true" />
                )}
                <span>Generate Now</span>
              </Button>
            </ButtonGroup>
          </Alert>
        ) : null}

        {manualPause ? (
          <Alert
            role="group"
            aria-label="Manual draft mode"
            className="gap-2 rounded-xl border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-3 [&>svg]:text-[var(--accent)]"
          >
            <Sparkle weight="duotone" aria-hidden="true" />
            <AlertTitle className="text-[13px] font-semibold">Auto-draft is off</AlertTitle>
            <AlertDescription className="text-[12.5px] leading-snug">
              Generate the note from buffered audio whenever you are ready.
            </AlertDescription>
            <Button
              type="button"
              variant="default"
              size="sm"
              className="col-span-2 mt-1 h-9 w-full"
              onClick={onGenerateNow}
              disabled={generateIsBusy || cancelBusy}
              aria-busy={generateIsBusy}
              title="Draft the note from the buffered audio now"
            >
              {generateIsBusy ? (
                <Spinner className="size-3.5" aria-hidden="true" />
              ) : (
                <Sparkle weight="fill" className="size-3.5" aria-hidden="true" />
              )}
              <span>Generate Note Now</span>
            </Button>
          </Alert>
        ) : null}

        {lastError ? (
          <motion.div
            key={lastError}
            initial={{ opacity: 0, x: reduce ? 0 : 0 }}
            animate={{ opacity: 1, x: reduce ? 0 : [0, -4, 4, -2, 0] }}
            transition={{ duration: 0.34, ease: PANEL_EASE }}
            className="min-w-0"
          >
            <Alert
              variant="destructive"
              role="status"
              className="gap-1 rounded-xl border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2.5"
            >
              <WarningCircle weight="fill" aria-hidden="true" />
              <AlertTitle className="text-[13px] font-semibold">Last error</AlertTitle>
              <AlertDescription className="text-[12.5px] leading-snug break-words">{lastError}</AlertDescription>
            </Alert>
          </motion.div>
        ) : null}
      </CardContent>

      <CardFooter className="flex-col items-stretch gap-2 border-[var(--border-subtle)] bg-[var(--surface-inset)] px-5 pt-5">
        {/* beUI Magnetic + ActionSwapBlur label + transitions.dev icon-swap */}
        <Magnetic strength={0.14} className="w-full">
          <Button
            type="button"
            variant="default"
            size="lg"
            className="h-11 w-full"
            onClick={onPrimary}
            disabled={primaryDisabled}
            aria-busy={primaryBusy !== null}
            title={primaryTitle}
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
            className="h-9 w-full min-w-0 px-2.5 max-[350px]:px-2"
            onClick={onCaptureFrame}
            disabled={frameBusy || !attached}
            aria-busy={frameBusy}
            title={attached ? 'Grab the current video frame and save it to this session' : notAttachedHint}
          >
            {frameBusy ? (
              <Spinner className="size-3.5" aria-hidden="true" />
            ) : (
              <Camera weight="duotone" className="size-3.5 max-[350px]:hidden" aria-hidden="true" />
            )}
            <ActionSwapBlurText value={frameBusy ? 'busy' : 'idle'}>
              {frameBusy ? 'Capturing…' : 'Capture Frame'}
            </ActionSwapBlurText>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 w-full min-w-0 px-2.5 max-[350px]:px-2"
            onClick={onGenerateNow}
            disabled={generateIsBusy || cancelBusy || !attached}
            aria-busy={generateIsBusy}
            title={attached ? 'Draft a note from the audio buffered so far' : notAttachedHint}
          >
            {generateIsBusy ? (
              <Spinner className="size-3.5" aria-hidden="true" />
            ) : (
              <Sparkle weight="duotone" className="size-3.5 max-[350px]:hidden" aria-hidden="true" />
            )}
            <ActionSwapBlurText value={generateIsBusy ? 'busy' : 'idle'}>
              {generateIsBusy ? 'Generating…' : 'Generate Note'}
            </ActionSwapBlurText>
          </Button>
        </div>

        <Button
          type="button"
          variant="outline"
          className="h-10 w-full"
          onClick={() => openWorkspaceSafe()}
          title="Open the full workspace: library, notes, slides and review"
        >
          <ArrowSquareOut weight="bold" aria-hidden="true" />
          <span className="flex-1 text-left">Open Workspace</span>
          <ArrowUpRight weight="bold" className="text-muted-foreground" aria-hidden="true" />
        </Button>
      </CardFooter>
    </Card>
  );
}
