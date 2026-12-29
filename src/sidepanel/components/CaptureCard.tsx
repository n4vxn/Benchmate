import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowSquareOut,
  ArrowUpRight,
  Camera,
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
import { getChunksForSession } from '../../storage/repository';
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

  /* Rolling transcript feed — hydrated from IndexedDB on resume, flowing smoothly as new lines arrive. */
  const sessionId = runtimeShown && rt ? rt.sessionId : null;
  const latestRaw =
    runtimeShown && rt && rt.captureAttached && typeof rt.latestTranscript === 'string'
      ? rt.latestTranscript.trim()
      : '';
  const detectedLanguageCode =
    runtimeShown && rt && typeof rt.detectedLanguage === 'string'
      ? rt.detectedLanguage.trim()
      : '';
  const detectedLanguage = detectedLanguageCode ? languageLabel(detectedLanguageCode) : '';

  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [transcriptExpanded, setTranscriptExpanded] = useState(false);
  const [transcriptRefreshTick, setTranscriptRefreshTick] = useState(0);
  const nextIdRef = useRef(1);
  const lastSessionRef = useRef<string | null>(null);
  const lastTextRef = useRef('');
  const feedRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  // Re-read persisted chunk transcripts whenever the background reports new
  // transcript/note activity (e.g. the final chunk finishing transcription
  // after Stop & Save) so ending words appear even if the user stopped early.
  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;
    const listener = (message: unknown): boolean => {
      if (!message || typeof message !== 'object') return false;
      const record = message as { target?: unknown; type?: unknown };
      if (record.target === 'sidepanel' && record.type === 'LIBRARY_CHANGED') {
        setTranscriptRefreshTick((value) => value + 1);
      }
      return false;
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  const transcriptRefreshKey =
    runtimeShown && rt
      ? [
          rt.sessionId ?? '',
          rt.captureAttached ? 'attached' : 'detached',
          rt.state,
          rt.chunkCount,
          rt.latestNoteVersion ?? 0,
          rt.latestTranscript ?? '',
          transcriptRefreshTick,
        ].join('|')
      : `none|${transcriptRefreshTick}`;

  useEffect(() => {
    const sessionChanged = sessionId !== lastSessionRef.current;
    if (sessionChanged) {
      lastSessionRef.current = sessionId;
      lastTextRef.current = '';
      stickToBottomRef.current = true;
      setLines([]);
    }

    if (!sessionId) return;
    // While capture is attached, live lines arrive through latestTranscript.
    // Once detached (Stop & Save / pause), re-read IndexedDB so the final
    // chunk's transcript is shown even if it finished after the stop click.
    if (!sessionChanged && rt?.captureAttached) return;

    let alive = true;
    void getChunksForSession(sessionId)
      .then((chunks) => {
        if (!alive || lastSessionRef.current !== sessionId) return;
        const sorted = chunks
          .slice()
          .sort((a, b) => a.startTime - b.startTime || a.seq - b.seq);

        const hydrated: TranscriptLine[] = [];
        for (const chunk of sorted) {
          const text = typeof chunk.transcriptText === 'string' ? chunk.transcriptText.trim() : '';
          if (!text) continue;
          if (hydrated.length > 0 && hydrated[hydrated.length - 1]?.text === text) continue;
          const time = chunk.startTime > 0 ? formatTimestamp(chunk.startTime) : '';
          hydrated.push({ id: nextIdRef.current++, time, text });
        }

        if (hydrated.length === 0) return;

        setLines((previous) => {
          const previousByText = new Map<string, TranscriptLine>();
          for (const line of previous) {
            if (!previousByText.has(line.text)) previousByText.set(line.text, line);
          }
          const merged: TranscriptLine[] = [];
          const seen = new Set<string>();
          for (const line of hydrated) {
            if (seen.has(line.text)) continue;
            seen.add(line.text);
            const existing = previousByText.get(line.text);
            merged.push(existing ? { ...existing, time: line.time || existing.time } : line);
          }
          for (const line of previous) {
            if (seen.has(line.text)) continue;
            // Drop a live preview that is just a truncated prefix of a
            // persisted chunk transcript.
            if (hydrated.some((item) => item.text.startsWith(line.text))) continue;
            seen.add(line.text);
            merged.push(line);
          }
          const last = merged[merged.length - 1];
          if (last) lastTextRef.current = last.text;
          return merged;
        });
      })
      .catch(() => {
        // Keep live lines even if reading cached chunks fails.
      });

    return () => {
      alive = false;
    };
  }, [sessionId, transcriptRefreshKey, rt?.captureAttached]);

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

  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const el = feedRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: reduce ? 'auto' : 'smooth',
    });
  }, [lines.length, reduce]);

  const handleFeedScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  const hasSessionChunks =
    runtimeShown && rt !== null && rt.sessionId !== null && rt.chunkCount > 0;
  const showTranscriptArea =
    attachedRuntime ||
    lines.length > 0 ||
    (hasSessionChunks && (rt?.state === 'GENERATING' || rt?.state === 'SAVED'));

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

      {/* Fixed middle slot: keeps Start/Stop button pinned in the exact same position. */}
      <div className="flex min-h-[148px] min-w-0 flex-1 flex-col overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          {isGenerating && !isListening ? (
            <motion.div
              key="generating"
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8, filter: 'blur(2px)' }}
              animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={{ duration: reduce ? 0.14 : 0.24, ease: EASE }}
              className="flex flex-1 flex-col justify-center gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-card p-3.5"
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
          ) : showTranscriptArea ? (
            <motion.div
              key="transcript-box"
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8, filter: 'blur(2px)' }}
              animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6, filter: 'blur(2px)' }}
              transition={{ duration: reduce ? 0.14 : 0.28, ease: EASE }}
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-card"
              data-tour="live-transcript"
            >
              <div className="flex shrink-0 items-center justify-between gap-2 px-3.5 pt-3 pb-2">
                <span className="truncate text-[11.5px] font-medium text-muted-foreground">
                  Transcript{detectedLanguage ? ` · ${detectedLanguage}` : ''}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  {lines.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => setTranscriptExpanded((v) => !v)}
                      className="cursor-pointer text-[11px] font-medium text-[var(--accent)] hover:underline"
                    >
                      {transcriptExpanded ? 'Show less' : `Read more (${lines.length})`}
                    </button>
                  ) : lines.length === 1 ? (
                    <span className="text-[10.5px] text-muted-foreground tabular-nums">1</span>
                  ) : null}
                </div>
              </div>

              <div
                ref={feedRef}
                onScroll={handleFeedScroll}
                className="relative flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 pb-3"
                style={{
                  maskImage:
                    transcriptExpanded && lines.length > 4
                      ? 'linear-gradient(to bottom, transparent 0%, black 22px, black 100%)'
                      : undefined,
                  WebkitMaskImage:
                    transcriptExpanded && lines.length > 4
                      ? 'linear-gradient(to bottom, transparent 0%, black 22px, black 100%)'
                      : undefined,
                }}
              >
                {lines.length > 0 ? (
                  <div className="mt-auto flex flex-col gap-2.5 pt-2">
                    {(transcriptExpanded ? lines : lines.slice(-1)).map((line, index, arr) => {
                      const isLatest = index === arr.length - 1;
                      return (
                        <motion.div
                          key={line.id}
                          layout={reduce ? false : 'position'}
                          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 12, filter: 'blur(2px)' }}
                          animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
                          transition={{ duration: reduce ? 0.12 : 0.28, ease: EASE }}
                          className={
                            isLatest
                              ? 'flex gap-2.5 text-[13px] leading-[1.6] text-foreground'
                              : 'flex gap-2.5 text-[12.5px] leading-[1.55] text-[var(--text-secondary)] transition-colors duration-300'
                          }
                        >
                          {line.time ? (
                            <span className="shrink-0 pt-0.5 text-[10.5px] font-medium text-muted-foreground tabular-nums">
                              {line.time}
                            </span>
                          ) : null}
                          {isLatest && isListening ? (
                            <StreamingText
                              text={line.text}
                              active
                              className="min-w-0 flex-1 gap-0 [&_p]:text-[13px] [&_p]:leading-[1.6] [&_p]:break-words"
                            />
                          ) : (
                            <span className="min-w-0 flex-1 break-words">{line.text}</span>
                          )}
                        </motion.div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="mt-auto pb-0.5">
                    <TextShimmer duration={2.2} className="text-[12.5px] text-muted-foreground">
                      {attachedRuntime ? 'Listening for speech…' : 'Finishing transcript…'}
                    </TextShimmer>
                  </div>
                )}
              </div>
            </motion.div>
          ) : (
            <div key="empty-slot" className="flex-1" aria-hidden="true" />
          )}
        </AnimatePresence>
      </div>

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
