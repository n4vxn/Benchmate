import {
  AUDIO_TIMESLICE_MS,
  AUTO_FRAME_MATCH_WINDOW_SECONDS,
  AUTO_FRAME_MIN_GAP_MS,
  MAX_AUTO_FRAMES_PER_SESSION,
  MAX_DEBUG_LOG_ENTRIES,
  MAX_VISION_FRAMES_PER_DRAFT,
  PERIODIC_FRAME_INTERVAL_SECONDS,
  SESSION_VISIBILITY_THRESHOLD_SECONDS,
  YOUTUBE_URL_PATTERNS,
} from '../shared/constants';
import { formatTimestamp } from '../shared/format';
import { randomId, sessionIdForVideo } from '../shared/ids';
import { choosePlaybackTab, type PlaybackTabInfo } from '../shared/playback-tabs';
import { filterLibraryForDisplay } from '../shared/session-filter';
import {
  DEFAULT_SETTINGS,
  getPauseThresholdMs,
  loadSettings,
  normalizeSettings,
  saveSettings,
  type AppSettings,
  type PauseThresholdSetting,
} from '../shared/settings';
import {
  isBackgroundCommand,
  isOffscreenEventMessage,
  isYouTubeEventMessage,
  requestOffscreen,
} from '../shared/messaging';
import type {
  AdEndEvent,
  AudioChunkSummary,
  BackgroundBroadcast,
  BackgroundCommand,
  CachedTranscriptSegment,
  CaptureRuntimeView,
  CommandErrorCode,
  CommandResult,
  ContentCommand,
  ContentCommandResponse,
  ContentStateSnapshot,
  DebugLevel,
  DebugLogEntry,
  EngineSnapshot,
  ExportFormat,
  ExportPayload,
  FrameRecord,
  FrameResultResponse,
  FrameTriggerReason,
  InputLanguageOverride,
  LibraryData,
  LiveFrame,
  OffscreenCommand,
  OffscreenEvent,
  OffscreenEventMessage,
  OffscreenPingData,
  OffscreenStartData,
  OffscreenStopData,
  PlayEvent,
  RecorderClock,
  SceneChangedEvent,
  SessionDetail,
  SessionRecord,
  TranscriptMode,
  TranslationSource,
  VideoLoadedEvent,
  VideoMetadata,
  YouTubeEvent,
  YouTubeEventMessage,
} from '../shared/types';
import {
  isWebPageUrl,
  isYouTubePageUrl,
  isYouTubeVideoUrl,
  parseYouTubeUrl,
} from '../shared/youtube-url';
import { readJpegDataUrlDimensions } from '../content/data-url';
import {
  SarvamApiError,
  buildKeyterms,
  createAdaptersForSettings,
  type AdapterRegistry,
  type GeneratedNoteDraft,
  type MomentDecision,
  type MomentFilterResult,
  type TranscriptionResult,
  type VisionResult,
} from '../adapters';
import { exportPlaylist, exportVideo } from '../storage/export';
import {
  addFrame,
  applyChunkStats,
  clearAllData,
  ensureSessionForVideo,
  estimateDataUrlBytes,
  getAudioChunk,
  getChunksForSession,
  getFramesForSession,
  getLatestNote,
  getLibraryData,
  getNotesForSession,
  getPlaylist,
  getSession,
  getSessionDetail,
  getTranscriptPreviewForSession,
  markSessionPaused,
  recomputeSessionStats,
  saveNote,
  updateChunkTranscription,
  updateSessionOptions,
} from '../storage/repository';
import {
  closeOffscreenDocument,
  ensureOffscreenDocument,
  hasOffscreenDocument,
} from './offscreen-manager';
import { SerialQueue, errorMessage } from './queue';
import {
  createClock,
  createFreshRuntime,
  loadPersistedRuntime,
  savePersistedRuntime,
  type InternalRuntime,
  type PersistedRuntimeState,
} from './runtime';

export type FlushReason = 'pause' | 'ended' | 'manual' | 'stop' | 'unload' | 'switch' | 'restore';

const CONTENT_SCRIPT_UNAVAILABLE_MESSAGE =
  'Benchmate could not access this tab. Click the Benchmate toolbar icon on the tab playing the video, then press Start Listening again (restricted pages like browser settings, the Chrome Web Store or PDF viewers are not supported).';

type CommandFailureResult = { ok: false; code: CommandErrorCode; message: string };
type FlushResult = { ok: true } | CommandFailureResult;

interface GenerationTask {
  id: number;
  epoch: number;
  reason: FlushReason;
  sessionId: string;
  session: SessionRecord;
  video: VideoMetadata;
  playlistTitle: string | null;
  playlistId: string | null;
  chunks: Awaited<ReturnType<typeof getChunksForSession>>;
  bufferedSeconds: number;
  generatedAt: string;
}

interface GenerationOutcome {
  draft: GeneratedNoteDraft;
  transcription: TranscriptionResult;
  filterResult: MomentFilterResult;
  frames: Awaited<ReturnType<typeof addFrame>>[];
  visionResults: VisionResult[];
  /** Final note markdown after optional translation. */
  contentMarkdown: string;
  /** Final note title. */
  title: string;
  /** Target language the saved markdown is written in. */
  language: string;
  translationSource: TranslationSource | null;
  /** Spoken language detected from transcription (null when unknown). */
  detectedLanguage: string | null;
  provider: string;
}

export interface EngineOptions {
  visibilityThresholdSeconds?: number;
  /** Test override: explicit pause threshold in ms (null = manual). Defaults to the persisted setting. */
  pauseThresholdMs?: number | null;
  /** Test override: explicit settings; when omitted settings are loaded from storage during init(). */
  settings?: AppSettings;
  /** Optional initial/explicit adapter registry (equivalent to passing `adapters`). */
  adapters?: AdapterRegistry;
  /** Force rebuilding adapters from settings even if `adapters` was injected. */
  useSettingsAdapters?: boolean;
}

interface SingleChunkTranscription {
  ok: boolean;
  skipped?: boolean;
  segments: CachedTranscriptSegment[];
  language: string | null;
  provider: string;
  error?: string;
}

interface SessionOptionsPatch {
  transcriptMode?: TranscriptMode;
  noteLanguage?: string;
  inputLanguageOverride?: InputLanguageOverride;
}

const TRANSCRIPT_PREVIEW_CHARS = 180;
const TRANSCRIPT_ERROR_MAX_CHARS = 400;
const TRANSCRIPT_MODES: ReadonlySet<string> = new Set(['codemix', 'translate', 'translit']);

function baseLanguageCode(code: string | null | undefined): string {
  if (typeof code !== 'string') return '';
  const trimmed = code.trim().toLowerCase();
  if (!trimmed) return '';
  return trimmed.split(/[-_]/)[0] ?? '';
}

/** Returns a usable language code, or null for empty/placeholder values. */
function normalizeDetectedLanguage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'unknown' || lower === 'auto' || lower === 'none' || lower === 'null') return null;
  return trimmed;
}

function normalizeNoteLanguage(value: unknown, fallback: string): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0) return trimmed;
  }
  const fallbackTrimmed = fallback.trim();
  return fallbackTrimmed.length > 0 ? fallbackTrimmed : 'en-IN';
}

function transcriptPreview(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  return trimmed.length > TRANSCRIPT_PREVIEW_CHARS ? trimmed.slice(0, TRANSCRIPT_PREVIEW_CHARS) : trimmed;
}

function normalizeCachedSegments(
  segments: unknown,
  fallbackChunkId: string | null,
): CachedTranscriptSegment[] {
  if (!Array.isArray(segments)) return [];
  const result: CachedTranscriptSegment[] = [];
  for (const raw of segments) {
    if (!raw || typeof raw !== 'object') continue;
    const candidate = raw as Partial<CachedTranscriptSegment>;
    if (typeof candidate.text !== 'string') continue;
    const start = typeof candidate.startTime === 'number' && Number.isFinite(candidate.startTime) ? candidate.startTime : 0;
    const endCandidate =
      typeof candidate.endTime === 'number' && Number.isFinite(candidate.endTime) ? candidate.endTime : start;
    const confidence =
      typeof candidate.confidence === 'number' && Number.isFinite(candidate.confidence) ? candidate.confidence : 0;
    result.push({
      id: typeof candidate.id === 'string' && candidate.id.length > 0 ? candidate.id : randomId('seg'),
      startTime: start,
      endTime: Math.max(start, endCandidate),
      text: candidate.text,
      confidence,
      chunkId: typeof candidate.chunkId === 'string' && candidate.chunkId.length > 0 ? candidate.chunkId : fallbackChunkId,
    });
  }
  return result;
}

function segmentsToText(segments: ReadonlyArray<CachedTranscriptSegment>): string {
  return segments
    .map((segment) => segment.text.trim())
    .filter((text) => text.length > 0)
    .join(' ');
}

interface SessionRuntimeData {
  session: SessionRecord;
  playlist: Awaited<ReturnType<typeof getPlaylist>>;
  chunkCount: number;
  bufferedSeconds: number;
  notes: Awaited<ReturnType<typeof getNotesForSession>>;
  latestNote: Awaited<ReturnType<typeof getLatestNote>>;
  autoFrameCount: number;
  dirty: boolean;
  /** Preview of the latest transcribed chunk text for this session. */
  latestTranscript: string;
}

interface LoadedSnapshot {
  video: VideoMetadata;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  isAd: boolean;
  playbackRate: number;
}

function normalizeNonNegative(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function normalizeRate(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1;
}

function targetNameForLog(video: VideoMetadata): string {
  return `${video.title} · ${video.channel}`;
}

function describeYouTubeEvent(event: YouTubeEvent): string | undefined {
  switch (event.type) {
    case 'VIDEO_LOADED':
      return `${event.video.title} · ${event.video.channel}${event.video.playlistId ? ` · list ${event.video.playlistId}` : ''}`;
    case 'METADATA_UPDATED':
      return `${event.video.title} · ${event.video.channel}`;
    case 'PLAY':
      return `${formatTimestamp(event.currentTime)} @ ${normalizeRate(event.playbackRate)}x`;
    case 'PAUSE':
      return `at ${formatTimestamp(event.currentTime)}`;
    case 'SEEK':
      return `to ${formatTimestamp(event.currentTime)}`;
    case 'ENDED':
      return `at ${formatTimestamp(event.currentTime)}`;
    case 'AD_START':
    case 'AD_END':
    case 'VIDEO_UNLOADED':
      return undefined;
    case 'SCENE_CHANGED':
      return undefined;
    case 'TICK':
      return undefined;
  }
}

function metadataFromSession(session: SessionRecord, playlistTitle: string | null): VideoMetadata {
  const parsed = parseYouTubeUrl(session.url);
  return {
    videoId: session.videoId,
    title: session.title,
    channel: session.channel,
    url: session.url,
    duration: session.duration,
    playlistId: session.playlistId,
    playlistTitle: playlistTitle ?? session.playlistId,
    playlistIndex: session.playlistIndex,
    description: session.description,
    chapters: session.chapters,
    source: parsed.source,
  };
}

function failure<T>(code: CommandErrorCode, message: string): CommandResult<T> {
  return { ok: false, code, message };
}

/**
 * The Ambient Notes engine. Every public entry point funnels through a single
 * SerialQueue; generation itself runs on a separate chain so playback can resume
 * (and new audio can be buffered) while a note is being drafted.
 */
export class Engine {
  /** Active adapter registry. Rebuilt from settings when adapters were not injected. */
  private adapters: AdapterRegistry;
  /** True when tests/callers injected a custom registry that settings must not replace. */
  private readonly useSettingsAdapters: boolean;
  /** Sessions below this many buffered seconds (and without a note) skip automatic drafts. 0 disables gating. */
  private readonly visibilityThresholdSeconds: number;
  private readonly queue = new SerialQueue();
  /** Wall-clock time of the last activation we observed per tab, for deterministic multi-tab arbitration. */
  private readonly lastTabActivatedAt = new Map<number, number>();
  private autoFollowInProgress = false;

  private settings: AppSettings;
  private settingsLoaded = false;
  private readonly settingsExplicit: boolean;
  /** Explicit test override for the pause threshold in ms (null = manual, undefined = use settings). */
  private readonly pauseThresholdOverride: number | null | undefined;

  private runtime: InternalRuntime = createFreshRuntime();
  private debugLog: DebugLogEntry[] = [];
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private pauseToken = 0;

  private broadcastTimer: ReturnType<typeof setTimeout> | null = null;
  private persistChain: Promise<void> = Promise.resolve();
  private lastTickPersistAt = 0;
  private lastOffscreenSyncErrorAt = 0;

  private readonly sessionGenerationChains = new Map<string, Promise<void>>();
  private generationSeq = 0;
  /** taskId -> session + snapshot chunk count for generations that have not finished saving yet. */
  private readonly inFlightGenerations = new Map<number, { sessionId: string; chunkCount: number }>();
  private pendingAutoFlushReason: FlushReason | null = null;

  /** Serial chain for all per-chunk transcription work (rolling while playing + generation-time collection). */
  private transcriptionChain: Promise<void> = Promise.resolve();
  /** Chunk ids currently queued or in flight on the transcription chain. */
  private readonly rollingQueuedChunks = new Set<string>();

  constructor(adapters?: AdapterRegistry, options: EngineOptions = {}) {
    const explicitAdapters = options.adapters ?? adapters;
    this.settings = normalizeSettings(options.settings ?? DEFAULT_SETTINGS);
    this.settingsExplicit = options.settings !== undefined;
    this.useSettingsAdapters = options.useSettingsAdapters ?? explicitAdapters === undefined;
    this.pauseThresholdOverride = options.pauseThresholdMs;
    this.adapters = explicitAdapters ?? this.buildSettingsAdapters(this.settings);
    const threshold = options.visibilityThresholdSeconds;
    this.visibilityThresholdSeconds =
      typeof threshold === 'number' && Number.isFinite(threshold)
        ? Math.max(0, threshold)
        : SESSION_VISIBILITY_THRESHOLD_SECONDS;
    this.runtime.pauseThresholdSeconds = this.pauseThresholdViewValue();
  }

  /* ------------------------------ Settings ------------------------------- */

  /** Builds the real Sarvam adapters for the current settings; failures surface loudly. */
  private buildSettingsAdapters(settings: AppSettings): AdapterRegistry {
    try {
      return createAdaptersForSettings(settings.apiKey);
    } catch (error) {
      this.addLog('adapters', 'error', 'Could not initialize the Sarvam service', errorMessage(error));
      throw error;
    }
  }

  /** Effective pause threshold in milliseconds; null means manual-only (no automatic draft). */
  private effectivePauseThresholdMs(): number | null {
    if (this.pauseThresholdOverride !== undefined) return this.pauseThresholdOverride;
    return getPauseThresholdMs(this.settings.pauseThreshold);
  }

  /** Value exposed to the UI on the runtime snapshot. */
  private pauseThresholdViewValue(): PauseThresholdSetting {
    const override = this.pauseThresholdOverride;
    if (override === undefined) return this.settings.pauseThreshold;
    if (override === null) return 'manual';
    if (override <= 45_000) return 30;
    if (override <= 90_000) return 60;
    return 'manual';
  }

  getSettings(): AppSettings {
    return { ...this.settings };
  }

  /**
   * Applies normalized settings: updates the pause threshold, rebuilds adapters
   * from the API key (unless adapters were injected), logs without ever
   * printing the key, and optionally broadcasts/persists the runtime.
   */
  private applySettings(
    next: AppSettings,
    opts: { broadcast?: boolean; persist?: boolean } = {},
  ): void {
    const normalized = normalizeSettings(next);
    const previous = this.settings;
    this.settings = normalized;
    if (this.useSettingsAdapters) {
      this.adapters = this.buildSettingsAdapters(normalized);
    }
    this.runtime.pauseThresholdSeconds = this.pauseThresholdViewValue();

    // Switching to manual while an auto-draft timer is pending cancels the timer
    // but keeps the paused state (Generate Now / Play still work).
    if (
      previous.pauseThreshold !== normalized.pauseThreshold &&
      this.effectivePauseThresholdMs() === null &&
      this.runtime.state === 'PAUSED_BUFFERING' &&
      this.runtime.captureAttached &&
      !this.runtime.isPlaying &&
      this.runtime.pauseDeadline !== null
    ) {
      this.disarmPauseTimer();
      this.runtime.pauseDeadline = null;
      this.addLog('background', 'info', 'Auto-draft set to manual — pending auto-draft timer cancelled');
    }

    const apiMode = normalized.apiKey.length > 0 ? 'direct Sarvam connection' : 'Benchmate service (no key needed)';
    this.addLog(
      'background',
      'info',
      'Settings applied',
      `auto-draft ${normalized.pauseThreshold === 'manual' ? 'manual' : `${normalized.pauseThreshold}s`} · live transcription ${normalized.liveAppend ? 'on' : 'off'} · ${apiMode}`,
    );
    if (opts.persist !== false) this.queuePersist();
    if (opts.broadcast !== false) {
      this.touch();
      this.broadcastState(true);
    }
  }

  /** Loads persisted settings once during init()/restore. */
  private async loadInitialSettings(): Promise<void> {
    if (this.settingsLoaded) return;
    this.settingsLoaded = true;
    if (this.settingsExplicit) {
      this.applySettings(this.settings, { broadcast: false, persist: false });
      return;
    }
    try {
      const loaded = await loadSettings();
      this.applySettings(loaded, { broadcast: false, persist: false });
    } catch (error) {
      this.addLog('background', 'warn', 'Could not load settings — using defaults', errorMessage(error));
      this.applySettings(DEFAULT_SETTINGS, { broadcast: false, persist: false });
    }
  }

  /**
   * Called by the background service worker when chrome.storage.local changes
   * (settings written directly by the workspace/side panel). No-op when
   * adapters/settings were injected by tests.
   */
  async reloadSettingsFromStorage(): Promise<void> {
    await this.init();
    if (this.settingsExplicit) return;
    let loaded: AppSettings;
    try {
      loaded = await loadSettings();
    } catch {
      return;
    }
    if (JSON.stringify(loaded) === JSON.stringify(this.settings)) return;
    await this.queue.enqueue(async () => {
      this.applySettings(loaded);
    });
  }

  /** True when a session is too small to be shown automatically (no note, below threshold). */
  private isBelowVisibilityThreshold(bufferedSeconds: number): boolean {
    return this.visibilityThresholdSeconds > 0 && bufferedSeconds < this.visibilityThresholdSeconds;
  }

  /* ------------------------------ Lifecycle ------------------------------ */

  init(): Promise<void> {
    if (!this.initPromise) this.initPromise = this.restoreRuntime();
    return this.initPromise;
  }

  private async restoreRuntime(): Promise<void> {
    const persisted = await loadPersistedRuntime();
    if (persisted) {
      this.runtime = persisted.runtime;
      this.debugLog = persisted.debugLog.slice(-MAX_DEBUG_LOG_ENTRIES);
    } else {
      this.runtime = createFreshRuntime();
    }
    await this.loadInitialSettings();
    this.runtime.pauseThresholdSeconds = this.pauseThresholdViewValue();
    if (!this.initialized) {
      this.initialized = true;
      try {
        await this.reconcileAfterWake();
      } catch (error) {
        this.addLog('background', 'warn', 'Could not fully reconcile runtime after wake', errorMessage(error));
      }
      this.broadcastState(true);
      this.queuePersist();
    }
  }

  /**
   * Called on every service-worker start. Offscreen documents outlive the
   * worker, so a ping tells us whether the persisted "attached" flag still has a
   * live media stream behind it. Anything interrupted is recovered from the
   * audio chunks already committed to IndexedDB.
   */
  private async reconcileAfterWake(): Promise<void> {
    const r = this.runtime;
    const persistedState = r.state;

    if (r.activeTabId === null) {
      // No active capture. A stale detached GENERATING state may still have
      // un-noted chunks; recover them below if a session exists.
      if (r.sessionId && persistedState === 'GENERATING') {
        await this.recoverDetachedSession(r.sessionId, false);
      }
      return;
    }

    if (!r.captureAttached) {
      if (persistedState === 'GENERATING' && r.sessionId) {
        this.addLog('background', 'warn', 'Recovering a detached generation interrupted by worker sleep');
        await this.recoverDetachedSession(r.sessionId, false);
      }
      return;
    }

    const ping = await this.tryPingOffscreen(1400);
    const streamAlive = Boolean(ping?.hasStream && ping.sessionId === r.sessionId);

    if (!streamAlive) {
      r.captureAttached = false;
      r.isPlaying = false;
      r.isAd = false;
      r.preAdState = null;
      this.disarmPauseTimer();
      r.pauseDeadline = null;
      r.lastError = 'Capture was interrupted while the background worker was asleep. Buffered audio was kept.';
      this.addLog(
        'background',
        'warn',
        'Tab capture was interrupted during worker sleep',
        ping ? 'Offscreen document had no matching stream' : 'Offscreen document unavailable; buffered audio remains in IndexedDB',
      );
      if (r.sessionId) {
        await this.recoverDetachedSession(r.sessionId, false);
      } else {
        r.state = 'IDLE';
      }
      return;
    }

    // The stream is alive: align persisted state with the offscreen recorder.
    if (persistedState === 'GENERATING') {
      this.addLog('background', 'warn', 'Resuming note generation interrupted by worker sleep');
      this.queue.enqueue(async () => {
        if (!this.runtime.captureAttached || this.runtime.sessionId !== r.sessionId) return;
        await this.triggerFlush('restore', { force: true });
        this.broadcastState(true);
        this.queuePersist();
      });
    } else if (persistedState === 'PAUSED_BUFFERING') {
      const sessionId = r.sessionId;
      if (!sessionId) return;
      if (ping?.recording) {
        // Playback resumed before the worker slept; the offscreen recorder is already running again.
        r.state = 'LISTENING';
        r.isPlaying = true;
        this.disarmPauseTimer();
        r.pauseDeadline = null;
      } else if (r.pauseDeadline === null) {
        // Manual pause threshold: there is no pending auto-draft to restore. Stay
        // paused until playback resumes or the user presses Generate Now.
        this.disarmPauseTimer();
        r.state = 'PAUSED_BUFFERING';
      } else {
        const deadline = r.pauseDeadline;
        r.pauseDeadline = deadline;
        if (deadline <= Date.now()) {
          // The debounce elapsed while the worker was asleep; fire (almost) immediately.
          this.armPauseTimer(sessionId, Date.now() + 50);
        } else {
          this.armPauseTimer(sessionId, deadline);
        }
      }
    } else if (persistedState === 'LISTENING' && !ping?.recording && r.isPlaying) {
      this.queue.enqueue(async () => {
        const rr = this.runtime;
        if (!rr.captureAttached || !rr.isPlaying || rr.isAd || !rr.sessionId) return;
        const ok = await this.ensureRecorderRunning(rr.sessionId);
        if (ok) rr.state = 'LISTENING';
        this.broadcastState(true);
        this.queuePersist();
      });
    } else if (persistedState === 'AD_PAUSED' && ping?.recording) {
      // Defensive: an ad paused state should never have a recording recorder.
      await this.pauseRecorderIfAny();
    }
    this.pushClockSync();
  }

  /** Rebuild stats for a session whose capture is no longer attached and draft a note if needed. */
  private async recoverDetachedSession(sessionId: string, force: boolean): Promise<void> {
    this.runtime.captureAttached = false;
    this.runtime.isPlaying = false;
    this.runtime.isAd = false;
    this.runtime.preAdState = null;
    this.disarmPauseTimer();
    this.runtime.pauseDeadline = null;
    this.pendingAutoFlushReason = null;

    const data = await this.loadSessionRuntimeData(sessionId).catch(() => null);
    if (!data) {
      this.runtime.state = 'SAVED';
      return;
    }
    if (this.runtime.sessionId === sessionId) {
      this.runtime.chunkCount = data.chunkCount;
      this.runtime.bufferedSeconds = data.bufferedSeconds;
      this.runtime.notedChunkCount = data.latestNote?.chunkCount ?? 0;
      this.runtime.dirtyChunks = data.dirty;
      this.runtime.autoFrameCount = data.autoFrameCount;
      this.runtime.noteCount = data.notes.length;
      this.runtime.latestNoteVersion = data.latestNote?.version ?? null;
      this.runtime.currentNoteId = data.latestNote?.id ?? null;
    }
    if (data.dirty || (force && data.chunkCount > 0)) {
      this.runtime.state = 'PAUSED_BUFFERING';
      // Recovering dirty audio after an interrupted draft stays forced, except
      // for tiny hidden sessions: those keep their chunks/dirty flag and wait
      // until playback crosses the visibility threshold.
      const canAutoRecover = !this.isBelowVisibilityThreshold(data.bufferedSeconds);
      const result = await this.triggerFlush('restore', { force: force || (data.dirty && canAutoRecover) });
      if (!result.ok && this.runtime.sessionId === sessionId) this.runtime.state = 'SAVED';
    } else if (this.runtime.sessionId === sessionId) {
      this.runtime.state = 'SAVED';
    }
  }

  /* ------------------------------- Snapshot ------------------------------ */

  private toRuntimeView(): CaptureRuntimeView {
    const r = this.runtime;
    return {
      activeTabId: r.activeTabId,
      state: r.state,
      captureAttached: r.captureAttached,
      sessionId: r.sessionId,
      video: r.video,
      playlistTitle: r.playlistTitle,
      currentTime: r.currentTime,
      duration: r.duration,
      playbackRate: r.playbackRate,
      isPlaying: r.isPlaying,
      isAd: r.isAd,
      chunkCount: r.chunkCount,
      bufferedSeconds: r.bufferedSeconds,
      noteCount: r.noteCount,
      latestNoteVersion: r.latestNoteVersion,
      currentNoteId: r.currentNoteId,
      dirtyChunks: r.dirtyChunks,
      pauseDeadline: r.pauseDeadline,
      lastError: r.lastError,
      startedAt: r.startedAt,
      updatedAt: r.updatedAt,
      latestTranscript: r.latestTranscript,
      detectedLanguage: r.detectedLanguage,
      pauseThresholdSeconds: r.pauseThresholdSeconds,
    };
  }

  getSnapshot(): EngineSnapshot {
    return {
      runtime: this.toRuntimeView(),
      debugLog: this.debugLog.slice(-MAX_DEBUG_LOG_ENTRIES),
      serverTime: Date.now(),
    };
  }

  /* ------------------------------ Log / IO ------------------------------- */

  private addLog(source: DebugLogEntry['source'], level: DebugLevel, message: string, detail?: string): void {
    const entry: DebugLogEntry = {
      id: randomId('log'),
      at: Date.now(),
      source,
      level,
      message,
      ...(detail ? { detail } : {}),
    };
    this.debugLog.push(entry);
    if (this.debugLog.length > MAX_DEBUG_LOG_ENTRIES) {
      this.debugLog.splice(0, this.debugLog.length - MAX_DEBUG_LOG_ENTRIES);
    }
    if (level !== 'info' || source !== 'offscreen') this.scheduleBroadcast();
  }

  private emitBroadcast(): void {
    const message: BackgroundBroadcast = {
      target: 'sidepanel',
      type: 'ENGINE_STATE',
      snapshot: this.getSnapshot(),
    };
    try {
      void chrome.runtime.sendMessage(message).catch(() => undefined);
    } catch {
      // No side panel open.
    }
  }

  private scheduleBroadcast(): void {
    if (this.broadcastTimer !== null) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      this.emitBroadcast();
    }, 40);
  }

  private broadcastState(immediate = false): void {
    if (immediate) {
      if (this.broadcastTimer !== null) {
        clearTimeout(this.broadcastTimer);
        this.broadcastTimer = null;
      }
      this.emitBroadcast();
      return;
    }
    this.scheduleBroadcast();
  }

  private notifyLibraryChanged(): void {
    const message: BackgroundBroadcast = { target: 'sidepanel', type: 'LIBRARY_CHANGED' };
    try {
      void chrome.runtime.sendMessage(message).catch(() => undefined);
    } catch {
      // No side panel open.
    }
  }

  private cloneRuntime(): InternalRuntime {
    const r = this.runtime;
    return {
      ...r,
      video: r.video ? { ...r.video, chapters: r.video.chapters.map((chapter) => ({ ...chapter })) } : null,
      clock: { ...r.clock },
    };
  }

  /** Persist a snapshot immediately, serialized so older snapshots never overwrite newer ones. */
  private queuePersist(): void {
    const payload: PersistedRuntimeState = {
      version: 1,
      runtime: this.cloneRuntime(),
      debugLog: this.debugLog.slice(-MAX_DEBUG_LOG_ENTRIES).map((entry) => ({ ...entry })),
      savedAt: Date.now(),
    };
    this.persistChain = this.persistChain.then(() => savePersistedRuntime(payload));
  }

  private touch(): void {
    this.runtime.updatedAt = Date.now();
  }

  private setClockFor(
    r: InternalRuntime,
    videoTime: number,
    isPlaying: boolean,
    syncedAtWall = Date.now(),
  ): RecorderClock {
    r.clock = createClock({
      videoTime: Math.max(0, normalizeNonNegative(videoTime)),
      duration: Math.max(0, r.duration),
      isPlaying,
      playbackRate: normalizeRate(r.playbackRate),
      syncedAtWall,
    });
    return r.clock;
  }

  /**
   * Freezes the runtime clock at the current extrapolated video position so the
   * recorder's final chunk gets an accurate end timestamp. Must be followed by
   * `pushClockSync()` before stopping the recorder.
   */
  private freezeClockForFlush(r: InternalRuntime): void {
    const now = Date.now();
    let videoTime = r.currentTime;
    if (r.clock.isPlaying) {
      const elapsed = Math.max(0, now - r.clock.syncedAtWall) / 1000;
      videoTime += elapsed * r.clock.playbackRate;
      if (r.duration > 0) videoTime = Math.min(videoTime, r.duration);
    }
    this.setClockFor(r, videoTime, false, now);
  }

  private pushClockSync(): Promise<void> {
    if (!this.runtime.captureAttached) return Promise.resolve();
    const command: OffscreenCommand = {
      target: 'offscreen',
      command: 'SYNC_CLOCK',
      clock: { ...this.runtime.clock },
    };
    return requestOffscreen(command).then(
      () => undefined,
      (error) => {
        const now = Date.now();
        if (now - this.lastOffscreenSyncErrorAt > 5000) {
          this.lastOffscreenSyncErrorAt = now;
          this.addLog('offscreen', 'warn', 'Clock sync failed', errorMessage(error));
        }
      },
    );
  }

  private withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  private async tryPingOffscreen(timeoutMs: number): Promise<OffscreenPingData | null> {
    try {
      if (!(await hasOffscreenDocument())) return null;
      const command: OffscreenCommand = { target: 'offscreen', command: 'PING' };
      return await this.withTimeout(requestOffscreen<OffscreenPingData>(command), timeoutMs, 'Offscreen ping');
    } catch {
      return null;
    }
  }

  /* ---------------------------- Pause timers ----------------------------- */

  private disarmPauseTimer(): void {
    if (this.pauseTimer !== null) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
    this.pauseToken += 1;
  }

  private armPauseTimer(sessionId: string, deadline: number): void {
    this.disarmPauseTimer();
    const token = ++this.pauseToken;
    const delay = Math.max(0, deadline - Date.now());
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      void this.handlePauseDeadline(sessionId, token).catch((error) => {
        this.addLog('background', 'error', 'Pause-debounce handler failed', errorMessage(error));
      });
    }, delay);
    if (this.runtime.sessionId === sessionId) this.runtime.pauseDeadline = deadline;
  }

  private async handlePauseDeadline(sessionId: string, token: number): Promise<void> {
    if (token !== this.pauseToken) return;
    await this.queue.enqueue(async () => {
      if (token !== this.pauseToken) return;
      const r = this.runtime;
      if (r.sessionId !== sessionId || !r.captureAttached) return;
      if (r.isAd || r.state === 'AD_PAUSED') return;
      if (r.pauseDeadline !== null && Date.now() + 25 < r.pauseDeadline) {
        this.armPauseTimer(sessionId, r.pauseDeadline);
        return;
      }
      r.pauseDeadline = null;
      if (this.effectivePauseThresholdMs() === null) {
        // Manual mode: never auto-draft from a pause.
        r.state = 'PAUSED_BUFFERING';
        this.broadcastState(true);
        this.queuePersist();
        return;
      }
      if (r.isPlaying) return;
      if (this.hasInFlightGeneration(sessionId)) {
        this.pendingAutoFlushReason = this.pendingAutoFlushReason ?? 'pause';
        this.addLog('background', 'info', 'Pause debounce elapsed while a draft is still generating');
        return;
      }
      if (this.isBelowVisibilityThreshold(r.bufferedSeconds)) {
        // Short / casual playback: no note yet. Keep the audio chunks and the
        // dirty flag so resuming later and crossing the threshold still drafts.
        r.dirtyChunks = r.chunkCount > this.coveredChunkCount(sessionId);
        r.state = 'SAVED';
        this.addLog(
          'background',
          'info',
          `Pause below ${this.visibilityThresholdSeconds}s visibility threshold — kept hidden without drafting`,
          `${formatTimestamp(r.bufferedSeconds)} buffered · ${r.chunkCount} chunk${r.chunkCount === 1 ? '' : 's'}`,
        );
        this.touch();
        this.broadcastState(true);
        this.queuePersist();
        return;
      }
      const latest = await getLatestNote(sessionId).catch(() => null);
      const needsGeneration = r.chunkCount > 0 && (latest === null || r.chunkCount > latest.chunkCount);
      if (!needsGeneration) {
        r.dirtyChunks = false;
        r.state = 'SAVED';
        this.touch();
        this.broadcastState(true);
        this.queuePersist();
        return;
      }
      await markSessionPaused(sessionId).catch(() => undefined);
      const result = await this.triggerFlush('pause', { force: false });
      if (!result.ok && r.sessionId === sessionId) r.state = 'SAVED';
      this.broadcastState(true);
      this.queuePersist();
    });
  }

  /* -------------------------- Generation helpers ------------------------- */

  private hasInFlightGeneration(sessionId: string): boolean {
    for (const inFlight of this.inFlightGenerations.values()) {
      if (inFlight.sessionId === sessionId) return true;
    }
    return false;
  }

  /** Number of chunks already covered for a session by a saved note or an in-flight snapshot. */
  private coveredChunkCount(sessionId: string): number {
    let covered = this.runtime.sessionId === sessionId ? this.runtime.notedChunkCount : 0;
    for (const inFlight of this.inFlightGenerations.values()) {
      if (inFlight.sessionId === sessionId) covered = Math.max(covered, inFlight.chunkCount);
    }
    return covered;
  }

  private async loadSessionRuntimeData(sessionId: string): Promise<SessionRuntimeData | null> {
    let session = await getSession(sessionId);
    if (!session) return null;
    const stats = await recomputeSessionStats(sessionId, { touch: false });
    if (stats.session) session = stats.session;
    const notes = await getNotesForSession(sessionId);
    const latestNote = notes[0] ?? null;
    const playlist = session.playlistId ? await getPlaylist(session.playlistId) : null;
    const frames = await getFramesForSession(sessionId).catch(() => []);
    const autoFrameCount = frames.filter((frame) => frame.triggerReason !== 'manual').length;
    const chunkCount = stats.chunkCount;
    const latestTranscript = await getTranscriptPreviewForSession(sessionId, TRANSCRIPT_PREVIEW_CHARS).catch(() => '');
    return {
      session,
      playlist,
      chunkCount,
      bufferedSeconds: session.totalBufferedSeconds,
      notes,
      latestNote,
      autoFrameCount,
      dirty: chunkCount > 0 && (latestNote === null || chunkCount > latestNote.chunkCount),
      latestTranscript,
    };
  }

  /**
   * Ensures the deterministic session exists. Brand-new sessions inherit the
   * user's default note language / transcript mode / input language; existing
   * sessions keep their own options.
   */
  private async ensureSessionWithDefaults(
    video: VideoMetadata,
    expectedSessionId: string,
  ): Promise<Awaited<ReturnType<typeof ensureSessionForVideo>>> {
    const existing = await getSession(expectedSessionId).catch(() => null);
    const ensured = await ensureSessionForVideo(video);
    if (existing) return ensured;
    const updated = await updateSessionOptions(ensured.session.id, {
      noteLanguage: this.settings.defaultNoteLanguage,
      transcriptMode: this.settings.defaultTranscriptMode,
      inputLanguageOverride: this.settings.defaultInputLanguage,
      detectedLanguage: null,
    }).catch(() => null);
    return updated ? { ...ensured, session: updated } : ensured;
  }

  private async refreshRuntimeStats(sessionId: string): Promise<{ chunkCount: number; bufferedSeconds: number }> {
    try {
      const stats = await recomputeSessionStats(sessionId, { touch: false });
      const r = this.runtime;
      if (r.sessionId === sessionId) {
        r.chunkCount = stats.chunkCount;
        r.bufferedSeconds = stats.session?.totalBufferedSeconds ?? 0;
        r.dirtyChunks = r.chunkCount > this.coveredChunkCount(sessionId);
      }
      return { chunkCount: stats.chunkCount, bufferedSeconds: stats.session?.totalBufferedSeconds ?? 0 };
    } catch (error) {
      this.addLog('storage', 'warn', 'Could not recompute session stats', errorMessage(error));
      return { chunkCount: 0, bufferedSeconds: 0 };
    }
  }

  private async beginGenerationForSession(
    sessionId: string,
    reason: FlushReason,
    markRuntime: InternalRuntime | null,
  ): Promise<{ started: boolean; code?: CommandErrorCode; message?: string }> {
    const session = await getSession(sessionId);
    if (!session) return { started: false, code: 'NO_SESSION', message: 'Session record not found.' };
    const chunks = await getChunksForSession(sessionId);
    if (chunks.length === 0) {
      return {
        started: false,
        code: 'NO_AUDIO_BUFFERED',
        message: 'No audio has been buffered yet — let the video play for a couple of seconds first.',
      };
    }
    const playlistTitle = markRuntime?.playlistTitle ?? null;
    const id = ++this.generationSeq;
    const task: GenerationTask = {
      id,
      epoch: this.runtime.epoch,
      reason,
      sessionId,
      session,
      video: metadataFromSession(session, markRuntime?.video?.playlistTitle ?? playlistTitle),
      playlistTitle,
      playlistId: session.playlistId,
      chunks,
      bufferedSeconds: session.totalBufferedSeconds,
      generatedAt: new Date().toISOString(),
    };

    if (markRuntime) {
      markRuntime.dirtyChunks = false;
      markRuntime.pauseDeadline = null;
      markRuntime.state = 'GENERATING';
      markRuntime.updatedAt = Date.now();
    }
    this.inFlightGenerations.set(id, { sessionId, chunkCount: chunks.length });
    this.addLog(
      'adapters',
      'info',
      `Generation #${id} started (${reason})`,
      `${chunks.length} chunk${chunks.length === 1 ? '' : 's'} · ${formatTimestamp(session.totalBufferedSeconds)} buffered · ${targetNameForLog(task.video)}`,
    );

    const previousChain = this.sessionGenerationChains.get(sessionId) ?? Promise.resolve();
    const run = previousChain.then(() => this.executeGeneration(task));
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.sessionGenerationChains.set(sessionId, settled);
    void settled.then(() => {
      if (this.sessionGenerationChains.get(sessionId) === settled) {
        this.sessionGenerationChains.delete(sessionId);
      }
    });
    void run.then(
      (outcome) => {
        void this.queue
          .enqueue(() => this.finishGeneration(task, outcome, null))
          .catch((error) => this.addLog('background', 'error', 'Could not finalize generated note', errorMessage(error)));
      },
      (error: unknown) => {
        void this.queue
          .enqueue(() => this.finishGeneration(task, null, error))
          .catch((finishError) => this.addLog('background', 'error', 'Could not finalize failed generation', errorMessage(finishError)));
      },
    );
    return { started: true };
  }

  /** Runs on the generation chain, outside the state queue, so playback can continue. */
  private async executeGeneration(task: GenerationTask): Promise<GenerationOutcome> {
    const adapters = this.adapters;
    // Start independent playlist lookup immediately alongside transcription.
    const playlistPromise =
      task.playlistId !== null ? getPlaylist(task.playlistId).catch(() => null) : Promise.resolve(null);

    // Chunk-level transcripts are cached in IndexedDB. Rolling transcription
    // (when live append is on) usually filled them while the video played; this
    // call waits for any in-flight rolling work, then transcribes missing chunks
    // one by one so a single failure never fails the whole draft.
    const transcription = await this.collectTranscription(task);
    if (transcription.segments.length === 0) {
      throw new SarvamApiError('No speech was transcribed for this session yet. Play a little more, then try again.', {
        status: 0,
        retryable: false,
      });
    }
    const filterResult = await adapters.momentFilter.filter({
      segments: transcription.segments,
      metadata: task.video,
    });

    // Extract text from captured slides/whiteboards via Sarvam Document AI.
    const frames = await this.selectFramesForGeneration(task, filterResult);
    let visionResults: VisionResult[] = [];
    if (frames.length > 0) {
      try {
        visionResults = await adapters.vision.analyzeFrames({
          frames,
          metadata: task.video,
        });
      } catch (error) {
        this.addLog('adapters', 'warn', 'Document AI slide OCR skipped', errorMessage(error));
        visionResults = [];
      }
    }

    // Target language for the note; source language comes from the transcript
    // (falling back to the session's detected language, then English).
    const targetNoteLanguage = normalizeNoteLanguage(
      task.session.noteLanguage,
      this.settings.defaultNoteLanguage,
    );
    const sourceLanguage =
      normalizeDetectedLanguage(transcription.languageCode) ??
      normalizeDetectedLanguage(task.session.detectedLanguage) ??
      'en-IN';
    const sourceBase = baseLanguageCode(sourceLanguage);
    const targetBase = baseLanguageCode(targetNoteLanguage);
    const needsTranslation = sourceBase.length > 0 && targetBase.length > 0 && sourceBase !== targetBase;

    const synthesizerProvider = adapters.synthesizer.provider;
    // Sarvam-105B writes every supported language directly, so it is asked for
    // the target language and no translation pass runs. Other synthesizers are
    // asked for the spoken language and the engine translates the markdown once.
    const synthesizedBySarvam105b = synthesizerProvider.toLowerCase().includes('sarvam-105b');
    const willTranslate = needsTranslation && !synthesizedBySarvam105b;
    const synthSession: SessionRecord = {
      ...task.session,
      detectedLanguage: sourceLanguage,
      noteLanguage: willTranslate ? sourceLanguage : targetNoteLanguage,
    };

    const draft = await adapters.synthesizer.synthesize({
      metadata: task.video,
      playlist: await playlistPromise,
      session: synthSession,
      transcript: transcription.segments,
      decisions: filterResult.decisions,
      kept: filterResult.kept,
      skippedCount: filterResult.skipped.length,
      visionResults,
      frames,
      chunkCount: task.chunks.length,
      bufferedSeconds: task.bufferedSeconds,
      generatedAt: task.generatedAt,
      adapters: {
        transcriber: transcription.provider || adapters.transcriber.provider,
        momentFilter: filterResult.provider || adapters.momentFilter.provider,
        vision: adapters.vision.provider,
        synthesizer: synthesizerProvider,
      },
    });

    let finalMarkdown = typeof draft.contentMarkdown === 'string' ? draft.contentMarkdown : '';
    if (!finalMarkdown.trim()) {
      throw new SarvamApiError('The note service returned an empty note. Try regenerating in a moment.', {
        status: 0,
        retryable: true,
      });
    }
    let finalLanguage = targetNoteLanguage;
    let translationSource: TranslationSource | null = null;
    let translatorProvider: string | null = null;
    const draftAlreadyTranslated =
      draft.translationSource === 'mayura' || draft.translationSource === 'sarvam-translate';
    const translator = adapters.translator;

    if (draftAlreadyTranslated) {
      // The synthesizer translated the note itself; don't translate twice.
      translationSource = draft.translationSource === 'mayura' ? 'mayura' : 'sarvam-translate';
      translatorProvider = translationSource;
      finalLanguage = targetNoteLanguage;
    } else if (willTranslate) {
      if (translator.provider === 'mock-translator') {
        throw new SarvamApiError('Translation is not available right now. Try again in a moment.', {
          status: 0,
          retryable: false,
        });
      }
      let translated: Awaited<ReturnType<typeof translator.translateMarkdown>>;
      try {
        translated = await translator.translateMarkdown({
          markdown: finalMarkdown,
          sourceLanguageCode: sourceLanguage,
          targetLanguageCode: targetNoteLanguage,
          preferredModel: 'auto',
        });
      } catch (error) {
        this.addLog(
          'adapters',
          'error',
          `Translation to ${targetNoteLanguage} failed`,
          errorMessage(error),
        );
        throw new SarvamApiError(
          `Could not translate the note to the selected language: ${errorMessage(error)}`,
          { status: 0, retryable: false },
        );
      }
      if (
        (translated.provider === 'mayura' || translated.provider === 'sarvam-translate') &&
        typeof translated.markdown === 'string' &&
        translated.markdown.trim().length > 0
      ) {
        finalMarkdown = translated.markdown;
        translationSource = translated.provider;
        translatorProvider = translated.provider;
        finalLanguage = targetNoteLanguage;
      } else {
        throw new SarvamApiError('The translation service returned an empty note. Try again in a moment.', {
          status: 0,
          retryable: false,
        });
      }
    } else {
      finalLanguage = targetNoteLanguage;
      translationSource =
        draft.translationSource ??
        (synthesizedBySarvam105b || synthesizerProvider.toLowerCase().includes('sarvam') ? 'sarvam-105b' : null);
    }

    const providerParts = [
      transcription.provider || adapters.transcriber.provider,
      filterResult.provider || adapters.momentFilter.provider,
      synthesizerProvider,
    ];
    if (translatorProvider !== null) providerParts.push(translatorProvider);

    return {
      draft,
      transcription,
      filterResult,
      frames,
      visionResults,
      contentMarkdown: finalMarkdown,
      title: draft.title || task.video.title,
      language: finalLanguage,
      translationSource,
      detectedLanguage: normalizeDetectedLanguage(transcription.languageCode),
      provider: providerParts.join(' → '),
    };
  }

  /* ------------------------ Chunk transcription -------------------------- */

  /** Serializes transcription work so rolling tasks finish in order before a generation collects them. */
  private enqueueTranscription<T>(work: () => Promise<T>): Promise<T> {
    const run = this.transcriptionChain.then(work, work);
    this.transcriptionChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Queues a single stored chunk for background transcription while the video plays. */
  private scheduleRollingTranscription(sessionId: string, chunkId: string): void {
    if (!this.settings.liveAppend) return;
    if (this.rollingQueuedChunks.has(chunkId)) return;
    this.rollingQueuedChunks.add(chunkId);
    void this.enqueueTranscription(async () => {
      try {
        await this.transcribeChunk(sessionId, chunkId, true);
      } catch (error) {
        this.addLog('adapters', 'warn', 'Rolling transcription task failed', errorMessage(error));
      } finally {
        this.rollingQueuedChunks.delete(chunkId);
      }
    });
  }

  /**
   * Transcribes one chunk in isolation and persists the result on the chunk
   * record. Success caches `done` + segments/text/language; any failure (incl.
   * 429s) stores `pending` + error so the chunk is never dropped and can be
   * retried by a later draft. Must run on the transcription chain.
   */
  private async transcribeChunk(
    sessionId: string,
    chunkId: string,
    updateLive: boolean,
  ): Promise<SingleChunkTranscription> {
    const transcriber = this.adapters.transcriber;
    const chunk = await getAudioChunk(chunkId);
    if (!chunk || chunk.sessionId !== sessionId) {
      return { ok: false, skipped: true, segments: [], language: null, provider: transcriber.provider };
    }
    if (chunk.transcriptStatus === 'done' && Array.isArray(chunk.transcriptSegments)) {
      return {
        ok: true,
        skipped: true,
        segments: chunk.transcriptSegments,
        language: normalizeDetectedLanguage(chunk.transcriptLanguage),
        provider: transcriber.provider,
      };
    }
    const session = await getSession(sessionId);
    if (!session) {
      return { ok: false, skipped: true, segments: [], language: null, provider: transcriber.provider };
    }
    let playlistTitle: string | null = null;
    if (session.playlistId) {
      const playlist = await getPlaylist(session.playlistId).catch(() => null);
      playlistTitle = playlist?.title ?? null;
    }
    const metadata = metadataFromSession(session, playlistTitle);
    const attempts = (typeof chunk.transcriptionAttempts === 'number' ? chunk.transcriptionAttempts : 0) + 1;

    try {
      const result = await transcriber.transcribe({
        chunks: [chunk],
        keyterms: buildKeyterms(metadata),
        metadata,
        session,
      });
      const segments = normalizeCachedSegments(result.segments, chunk.id);
      const text = segmentsToText(segments);
      const language =
        normalizeDetectedLanguage(result.languageCode) ?? normalizeDetectedLanguage(chunk.transcriptLanguage);
      await updateChunkTranscription(chunkId, {
        transcriptStatus: 'done',
        transcriptText: text,
        transcriptSegments: segments,
        transcriptLanguage: language,
        transcriptionAttempts: attempts,
        transcriptionError: null,
      });
      if (updateLive) {
        await this.publishRollingTranscription(sessionId, text, language);
      } else {
        // Generation-time transcription (e.g. the final chunk after Stop & Save)
        // must still refresh the workspace transcript and side panel feed.
        this.notifyLibraryChanged();
      }
      return { ok: true, segments, language, provider: result.provider || transcriber.provider };
    } catch (error) {
      const message = errorMessage(error).slice(0, TRANSCRIPT_ERROR_MAX_CHARS);
      await updateChunkTranscription(chunkId, {
        transcriptStatus: 'pending',
        transcriptionAttempts: attempts,
        transcriptionError: message,
      }).catch(() => undefined);
      this.addLog(
        'adapters',
        'warn',
        'Chunk transcription failed — kept pending for a retry',
        `${chunkId} · attempt ${attempts} · ${message}`,
      );
      return { ok: false, segments: [], language: null, provider: transcriber.provider, error: message };
    }
  }

  /** Pushes rolling transcript preview + detected language into the runtime and session record. */
  private async publishRollingTranscription(
    sessionId: string,
    text: string,
    language: string | null,
  ): Promise<void> {
    await this.queue.enqueue(async () => {
      if (language) {
        await updateSessionOptions(sessionId, { detectedLanguage: language }).catch(() => null);
      }
      const r = this.runtime;
      if (r.sessionId === sessionId) {
        if (text) r.latestTranscript = transcriptPreview(text);
        if (language) r.detectedLanguage = language;
        this.touch();
        this.broadcastState(true);
        this.queuePersist();
      }
      this.notifyLibraryChanged();
    });
  }

  /**
   * Builds the transcript for a generation snapshot: waits for earlier rolling
   * tasks, reuses cached `done` chunks, and transcribes only missing/pending
   * chunks (even when live append is off). Failed chunks are logged and skipped
   * so the draft still proceeds with whatever transcript is available.
   */
  private async collectTranscription(task: GenerationTask): Promise<TranscriptionResult> {
    return this.enqueueTranscription(async () => {
      const providerFallback = this.adapters.transcriber.provider;
      const snapshotIds = new Set(task.chunks.map((chunk) => chunk.id));
      const freshChunks = (await getChunksForSession(task.sessionId)).filter((chunk) => snapshotIds.has(chunk.id));
      const merged: CachedTranscriptSegment[] = [];
      let languageCode: string | null = null;
      let provider = providerFallback;
      let failed = 0;

      for (const chunk of freshChunks) {
        if (chunk.transcriptStatus === 'done' && Array.isArray(chunk.transcriptSegments)) {
          merged.push(...chunk.transcriptSegments);
          if (!languageCode) languageCode = normalizeDetectedLanguage(chunk.transcriptLanguage);
          continue;
        }
        const result = await this.transcribeChunk(task.sessionId, chunk.id, false);
        if (result.ok) {
          merged.push(...result.segments);
          if (!languageCode && result.language) languageCode = result.language;
          if (result.provider) provider = result.provider;
        } else if (!result.skipped) {
          failed += 1;
        }
      }

      merged.sort(
        (a, b) =>
          a.startTime - b.startTime ||
          a.endTime - b.endTime ||
          String(a.chunkId ?? '').localeCompare(String(b.chunkId ?? '')) ||
          a.id.localeCompare(b.id),
      );
      if (failed > 0) {
        this.addLog(
          'adapters',
          'warn',
          `${failed} of ${freshChunks.length} chunk${freshChunks.length === 1 ? '' : 's'} could not be transcribed — drafting with the available transcript`,
          `Session ${task.sessionId}`,
        );
      }
      return {
        segments: merged,
        provider,
        languageCode: languageCode ?? normalizeDetectedLanguage(task.session.detectedLanguage) ?? 'unknown',
      };
    });
  }

  /**
   * Picks which previously saved frames actually illustrate this draft.
   * Flagged kept moments (shouldCaptureFrame) get first pick; each moment takes
   * the closest unused frame within AUTO_FRAME_MATCH_WINDOW_SECONDS. Up to two
   * high-importance fallback moments are added so visual notes still work when
   * the transcript filter flagged nothing. Selection is deterministic.
   */
  private async selectFramesForGeneration(
    task: GenerationTask,
    filterResult: MomentFilterResult,
  ): Promise<FrameRecord[]> {
    const allFrames = await getFramesForSession(task.sessionId).catch(() => [] as FrameRecord[]);
    if (allFrames.length === 0) return [];

    let rangeStart = Number.POSITIVE_INFINITY;
    let rangeEnd = Number.NEGATIVE_INFINITY;
    for (const chunk of task.chunks) {
      rangeStart = Math.min(rangeStart, chunk.startTime);
      rangeEnd = Math.max(rangeEnd, chunk.endTime);
    }
    if (!Number.isFinite(rangeStart) || !Number.isFinite(rangeEnd)) return [];

    // Only frames whose timestamps fall inside the buffered snapshot (small
    // boundary tolerance) are eligible, so frames captured after the snapshot
    // during an in-flight generation never leak into an older version.
    const candidates = allFrames
      .filter((frame) => frame.timestamp >= Math.max(0, rangeStart - 1.5) && frame.timestamp <= rangeEnd + 1.5)
      .slice()
      .sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
    if (candidates.length === 0) return [];

    const matchWindow = Math.max(1, AUTO_FRAME_MATCH_WINDOW_SECONDS);
    const triggerBonus = (reason: FrameTriggerReason): number => {
      if (reason === 'scene_change') return 0.1;
      if (reason === 'manual') return 0.07;
      if (reason === 'periodic') return 0.04;
      if (reason === 'moment_filter') return 0.02;
      return 0;
    };
    const distanceToMoment = (frame: FrameRecord, moment: MomentDecision): number => {
      const start = moment.startTime;
      const end = Math.max(start, moment.endTime);
      if (frame.timestamp < start) return start - frame.timestamp;
      if (frame.timestamp > end) return frame.timestamp - end;
      return 0;
    };
    const byImportance = (a: MomentDecision, b: MomentDecision): number =>
      b.importance - a.importance || a.startTime - b.startTime || a.segmentId.localeCompare(b.segmentId);

    const selected = new Map<string, { frame: FrameRecord; score: number }>();
    const pickFor = (moment: MomentDecision, ignoreWindow: boolean): { frame: FrameRecord; score: number } | null => {
      let best: { frame: FrameRecord; score: number } | null = null;
      for (const frame of candidates) {
        if (selected.has(frame.id)) continue;
        const distance = distanceToMoment(frame, moment);
        if (!ignoreWindow && distance > matchWindow) continue;
        const proximity = 1 - Math.min(1, distance / matchWindow);
        const score = moment.importance * 0.65 + proximity * 0.3 + triggerBonus(frame.triggerReason);
        if (
          best === null ||
          score > best.score + 1e-9 ||
          (Math.abs(score - best.score) <= 1e-9 &&
            (frame.timestamp < best.frame.timestamp ||
              (frame.timestamp === best.frame.timestamp && frame.id.localeCompare(best.frame.id) < 0)))
        ) {
          best = { frame, score };
        }
      }
      return best;
    };
    const addForMoment = (moment: MomentDecision, ignoreWindow = false): boolean => {
      const pick = pickFor(moment, ignoreWindow);
      if (!pick) return false;
      selected.set(pick.frame.id, pick);
      return true;
    };

    const flagged = filterResult.kept.filter((decision) => decision.shouldCaptureFrame).sort(byImportance);
    for (const moment of flagged) {
      if (selected.size >= MAX_VISION_FRAMES_PER_DRAFT) break;
      addForMoment(moment);
    }

    const fallbackMoments = filterResult.kept.slice().sort(byImportance);
    let fallbackAdded = 0;
    const fallbackTarget = selected.size === 0 ? 2 : 1;
    for (const moment of fallbackMoments) {
      if (selected.size >= MAX_VISION_FRAMES_PER_DRAFT || fallbackAdded >= fallbackTarget) break;
      if (moment.shouldCaptureFrame) continue;
      if (addForMoment(moment)) fallbackAdded += 1;
    }

    if (selected.size === 0) {
      const anchor = fallbackMoments[0] ?? flagged[0] ?? null;
      if (anchor) {
        addForMoment(anchor, true);
      } else {
        // No transcript moments at all: keep at most two evenly-spaced visuals.
        const first = candidates[0];
        const last = candidates[candidates.length - 1];
        if (first) selected.set(first.id, { frame: first, score: 0 });
        if (last && candidates.length > 1) selected.set(last.id, { frame: last, score: 0 });
      }
    }

    const chosen = [...selected.values()]
      .sort((a, b) => a.frame.timestamp - b.frame.timestamp || a.frame.id.localeCompare(b.frame.id))
      .map((entry) => entry.frame);

    this.addLog(
      'adapters',
      'info',
      `Frame selection: ${chosen.length} of ${candidates.length} saved frame${candidates.length === 1 ? '' : 's'} sent to vision`,
      chosen.length > 0 ? chosen.map((frame) => formatTimestamp(frame.timestamp)).join(', ') : 'no saved frame near a kept moment',
    );
    return chosen;
  }

  private async finishGeneration(
    task: GenerationTask,
    outcome: GenerationOutcome | null,
    error: unknown,
  ): Promise<void> {
    this.inFlightGenerations.delete(task.id);
    if (task.epoch !== this.runtime.epoch) {
      // Clear Storage happened while adapters were running; discard this result.
      this.addLog('background', 'info', `Discarded stale generation #${task.id} after storage reset`);
      return;
    }

    const r = this.runtime;
    const isCurrentSession = r.sessionId === task.sessionId;
    let generated = false;
    let failureMessage: string | null = null;

    if (error || !outcome) {
      failureMessage = error ? errorMessage(error) : 'Unknown adapter error';
    } else {
      try {
        const note = await saveNote({
          sessionId: task.sessionId,
          title: outcome.title || task.video.title,
          contentMarkdown: outcome.contentMarkdown,
          timelineEntries: outcome.draft.timelineEntries,
          reviewQuestions: outcome.draft.reviewQuestions,
          status: 'draft',
          provider: outcome.provider,
          chunkCount: task.chunks.length,
          keptMomentCount: outcome.filterResult.kept.length,
          skippedMomentCount: outcome.filterResult.skipped.length,
          frameIds: outcome.frames.map((frame) => frame.id),
          generatedAt: task.generatedAt,
          language: outcome.language,
          translationSource: outcome.translationSource,
          versionTimestamp: new Date().toISOString(),
          concepts: outcome.draft.concepts,
          quiz: outcome.draft.quiz,
        });
        generated = true;
        try {
          await updateSessionOptions(
            task.sessionId,
            outcome.detectedLanguage ? { detectedLanguage: outcome.detectedLanguage } : {},
          );
        } catch {
          // Detection cache is best-effort; the note itself is already saved.
        }
        const spokenText = transcriptPreview(segmentsToText(outcome.transcription.segments));
        if (isCurrentSession) {
          r.noteCount = Math.max(r.noteCount + 1, note.version);
          r.latestNoteVersion = Math.max(r.latestNoteVersion ?? 0, note.version);
          r.currentNoteId = note.id;
          r.notedChunkCount = Math.max(r.notedChunkCount, task.chunks.length);
          r.dirtyChunks = r.chunkCount > this.coveredChunkCount(task.sessionId);
          r.lastError = null;
          if (spokenText) r.latestTranscript = spokenText;
          if (outcome.detectedLanguage) r.detectedLanguage = outcome.detectedLanguage;
        }
        this.addLog(
          'adapters',
          'info',
          `Draft note v${note.version} saved`,
          `${outcome.transcription.segments.length} segments · ${outcome.filterResult.kept.length} kept · ${outcome.filterResult.skipped.length} skipped · ${outcome.frames.length} frame${outcome.frames.length === 1 ? '' : 's'} analyzed${outcome.translationSource ? ` · ${outcome.translationSource} → ${outcome.language}` : ''}`,
        );
        this.notifyLibraryChanged();
      } catch (saveError) {
        failureMessage = errorMessage(saveError);
      }
    }

    if (failureMessage !== null) {
      this.addLog('adapters', 'error', `Generation #${task.id} failed`, failureMessage);
      if (isCurrentSession) {
        r.lastError = `Note generation failed: ${failureMessage}`;
        r.dirtyChunks = r.chunkCount > this.coveredChunkCount(task.sessionId);
      }
    }

    const pendingReason = this.pendingAutoFlushReason;
    if (isCurrentSession) {
      await this.resolveStateAfterGeneration(task.sessionId, generated, pendingReason);
    } else if (generated) {
      this.addLog('background', 'info', `Saved note for previous session ${task.sessionId} after switching`);
    }

    // A pause/end/stop arrived while this generation was in flight. If new audio
    // has been buffered since the snapshot, start one follow-up generation now.
    if (isCurrentSession) {
      this.pendingAutoFlushReason = null;
      await this.maybeRunPendingFollowUp(task, generated, pendingReason);
    }

    this.touch();
    this.broadcastState(true);
    this.queuePersist();
  }

  private async resolveStateAfterGeneration(
    sessionId: string,
    generated: boolean,
    pendingReason: FlushReason | null,
  ): Promise<void> {
    const r = this.runtime;
    if (r.sessionId !== sessionId) return;

    if (!r.captureAttached) {
      if (pendingReason === 'stop' && r.dirtyChunks) return; // follow-up will run
      r.state = 'SAVED';
      r.pauseDeadline = null;
      return;
    }
    if (r.isAd || r.state === 'AD_PAUSED') {
      r.state = 'AD_PAUSED';
      if (r.preAdState === 'GENERATING') r.preAdState = 'SAVED';
      return;
    }
    if (r.isPlaying) {
      const ok = await this.ensureRecorderRunning(sessionId);
      r.state = ok ? 'LISTENING' : generated ? 'SAVED' : 'SAVED';
      return;
    }
    if (generated && pendingReason === 'pause' && r.dirtyChunks) {
      // Follow-up generation will pick up chunks recorded after the snapshot.
      r.state = 'PAUSED_BUFFERING';
      return;
    }
    if (r.pauseDeadline !== null) {
      r.state = 'PAUSED_BUFFERING';
      return;
    }
    r.state = 'SAVED';
  }

  private async maybeRunPendingFollowUp(
    task: GenerationTask,
    generated: boolean,
    pendingReason: FlushReason | null,
  ): Promise<void> {
    if (!pendingReason) return;
    const r = this.runtime;
    if (r.sessionId !== task.sessionId) return;
    if (!generated) {
      if (r.pauseDeadline !== null && r.captureAttached) r.state = 'PAUSED_BUFFERING';
      else if (r.captureAttached && !r.isPlaying) r.state = 'SAVED';
      return;
    }
    if (r.isAd || r.isPlaying) return;

    if (r.captureAttached) {
      if ((pendingReason === 'pause' || pendingReason === 'ended') && r.dirtyChunks) {
        r.state = 'PAUSED_BUFFERING';
        const result = await this.triggerFlush(pendingReason === 'ended' ? 'ended' : 'pause', { force: false });
        if (!result.ok) r.state = 'SAVED';
      } else if (r.pauseDeadline === null) {
        r.state = 'SAVED';
      }
      return;
    }

    if (pendingReason === 'stop' && r.dirtyChunks) {
      const result = await this.triggerFlush('stop', { force: false });
      if (!result.ok) r.state = 'SAVED';
    }
  }

  /** Stops the recorder (if any), recomputes stats, and drafts a note when required. */
  private async triggerFlush(reason: FlushReason, options: { force: boolean }): Promise<FlushResult> {
    const r = this.runtime;
    const sessionId = r.sessionId;
    if (!sessionId) return { ok: false, code: 'NO_SESSION', message: 'No active listening session.' };
    if (this.hasInFlightGeneration(sessionId)) {
      return { ok: false, code: 'BUSY', message: 'A note is already being generated for this session.' };
    }

    const previousState = r.state;
    this.disarmPauseTimer();
    r.pauseDeadline = null;

    if (r.captureAttached) {
      this.freezeClockForFlush(r);
      await this.pushClockSync();
      await this.stopRecorderForFlush();
    }
    await this.refreshRuntimeStats(sessionId);

    const latest = await getLatestNote(sessionId).catch(() => null);
    if (latest) {
      r.noteCount = Math.max(r.noteCount, 1);
      r.latestNoteVersion = Math.max(r.latestNoteVersion ?? 0, latest.version);
      r.currentNoteId = latest.id;
      r.notedChunkCount = Math.max(r.notedChunkCount, latest.chunkCount);
    }
    r.dirtyChunks = r.chunkCount > this.coveredChunkCount(sessionId);

    const belowVisibilityThreshold = !options.force && this.isBelowVisibilityThreshold(r.bufferedSeconds);
    if (!options.force && (!r.dirtyChunks || belowVisibilityThreshold)) {
      if (belowVisibilityThreshold) {
        // Too small to draft automatically. `dirtyChunks` is intentionally kept
        // so a later pause after crossing the threshold still drafts a note.
        this.addLog(
          'background',
          'info',
          `Skipped automatic draft (${reason}): session below ${this.visibilityThresholdSeconds}s visibility threshold`,
          `${formatTimestamp(r.bufferedSeconds)} buffered`,
        );
      }
      if (r.captureAttached && r.isPlaying && !r.isAd) {
        const ok = await this.ensureRecorderRunning(sessionId);
        r.state = ok ? 'LISTENING' : previousState === 'ARMED' ? 'ARMED' : 'SAVED';
      } else if (r.captureAttached && r.isAd) {
        r.state = 'AD_PAUSED';
      } else if (!r.captureAttached) {
        r.state = 'SAVED';
      } else if (r.noteCount === 0 && r.chunkCount === 0 && previousState === 'ARMED') {
        r.state = 'ARMED';
      } else {
        r.state = 'SAVED';
      }
      return { ok: true };
    }

    const started = await this.beginGenerationForSession(sessionId, reason, r);
    if (!started.started) {
      const emptyBuffer = started.code === 'NO_AUDIO_BUFFERED';
      if (r.captureAttached && r.isPlaying && !r.isAd) {
        const ok = await this.ensureRecorderRunning(sessionId);
        r.state = ok ? 'LISTENING' : previousState === 'ARMED' ? 'ARMED' : 'SAVED';
      } else if (r.captureAttached && r.isAd) {
        r.state = 'AD_PAUSED';
      } else if (r.captureAttached) {
        r.state = previousState === 'ARMED' && emptyBuffer && r.noteCount === 0 ? 'ARMED' : 'SAVED';
      } else {
        r.state = 'SAVED';
      }
      return {
        ok: false,
        code: started.code ?? 'NO_AUDIO_BUFFERED',
        message: started.message ?? 'No audio has been buffered yet.',
      };
    }

    // Playback may have resumed during the stop/snapshot awaits. Start buffering
    // again immediately while generation proceeds on its own chain.
    if (r.captureAttached && r.isPlaying && !r.isAd) {
      const ok = await this.ensureRecorderRunning(sessionId);
      r.state = ok ? 'LISTENING' : 'GENERATING';
    } else if (r.captureAttached && r.isAd) {
      r.state = 'AD_PAUSED';
      if (r.preAdState === 'GENERATING') r.preAdState = 'SAVED';
    }
    return { ok: true };
  }

  /* --------------------------- Offscreen helpers ------------------------- */

  private async stopRecorderForFlush(): Promise<void> {
    const command: OffscreenCommand = { target: 'offscreen', command: 'STOP_RECORDING' };
    try {
      await requestOffscreen<OffscreenStopData>(command);
    } catch (error) {
      // "No active recorder" is normal when flushing an already-paused capture;
      // only log when the offscreen document itself is unreachable.
      if (!/No receiver|Receiving end does not exist|Offscreen document unreachable/i.test(errorMessage(error))) {
        this.addLog('offscreen', 'info', 'Stopping recorder returned an error', errorMessage(error));
      }
    }
  }

  private async pauseRecorderIfAny(): Promise<void> {
    const command: OffscreenCommand = { target: 'offscreen', command: 'PAUSE_RECORDING' };
    try {
      await requestOffscreen(command);
    } catch (error) {
      this.addLog('offscreen', 'warn', 'Could not pause recorder', errorMessage(error));
    }
  }

  private async ensureRecorderRunning(sessionId: string): Promise<boolean> {
    const r = this.runtime;
    if (!r.captureAttached || r.sessionId !== sessionId || r.isAd) return false;
    const clock = this.setClockFor(r, r.currentTime, r.isPlaying);
    const command: OffscreenCommand = {
      target: 'offscreen',
      command: 'START_RECORDING',
      sessionId,
      clock,
    };
    try {
      await requestOffscreen<OffscreenStartData>(command);
      return true;
    } catch (error) {
      const message = errorMessage(error);
      r.lastError = `Recorder could not start: ${message}`;
      this.addLog('offscreen', 'error', 'Recorder could not start or resume', message);
      return false;
    }
  }

  private async sendContentCommand<T>(tabId: number, command: ContentCommand, timeoutMs = 1600): Promise<T | null> {
    try {
      const response = await this.withTimeout(
        chrome.tabs.sendMessage(tabId, command) as Promise<T>,
        timeoutMs,
        `Content command ${command.type}`,
      );
      return response ?? null;
    } catch (error) {
      this.addLog('content', 'warn', `Content command ${command.type} failed`, errorMessage(error));
      return null;
    }
  }

  private async sendContentObserving(tabId: number, observing: boolean): Promise<void> {
    await this.sendContentCommand(tabId, { target: 'youtube-content', type: 'SET_OBSERVING', observing }, 1500);
  }

  /**
   * Lightweight content-script probe. A missing receiver (generic pages before
   * injection, stale YouTube tabs) is expected, so failures are silent.
   */
  private async pingContent(tabId: number): Promise<boolean> {
    try {
      const response = await this.withTimeout(
        chrome.tabs.sendMessage(tabId, {
          target: 'youtube-content',
          type: 'PING_CONTENT',
        } as ContentCommand) as Promise<unknown>,
        700,
        'Content ping',
      );
      return Boolean(response && typeof response === 'object' && (response as { ok?: unknown }).ok === true);
    } catch {
      return false;
    }
  }

  /**
   * Make sure a content observer is installed on the tab. YouTube pages get the
   * static content script; any other HTTP(S) page gets it injected on demand
   * (activeTab + scripting). A stale content script on YouTube is recovered by
   * re-injecting when the ping fails.
   */
  private async ensureContentObserver(tabId: number): Promise<'present' | 'injected' | 'unavailable'> {
    if (await this.pingContent(tabId)) return 'present';
    try {
      const scripting = chrome.scripting;
      if (!scripting || typeof scripting.executeScript !== 'function') {
        this.addLog('content', 'warn', 'Content observer injection unavailable', 'chrome.scripting API is not available');
        return 'unavailable';
      }
      await scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      this.addLog('content', 'info', 'Injected content observer', `tab ${tabId}`);
      return 'injected';
    } catch (error) {
      this.addLog('content', 'warn', 'Content observer injection failed', errorMessage(error));
      return 'unavailable';
    }
  }

  private async requestFrameFromContent(tabId: number, reason: FrameTriggerReason): Promise<FrameResultResponse['frame'] | null> {
    const command: ContentCommand = {
      target: 'youtube-content',
      type: 'CAPTURE_FRAME_REQUEST',
      requestId: randomId('frame_req'),
      reason,
    };
    try {
      const response = await this.withTimeout(
        chrome.tabs.sendMessage(tabId, command) as Promise<FrameResultResponse | undefined>,
        4000,
        'Frame capture request',
      );
      if (!response) {
        this.addLog('content', 'warn', 'Frame capture failed', 'No response from content script');
      } else if (!response.ok || !response.frame) {
        this.addLog('content', 'warn', 'Frame capture failed', response.error ?? 'Unknown frame capture error');
      } else {
        return response.frame;
      }
    } catch (error) {
      this.addLog('content', 'warn', 'Frame capture request failed', errorMessage(error));
    }
    // Best-effort fallback for generic/audio-only pages whose <video> lives in a
    // frame, uses DRM, or is drawn to a canvas: capture the visible tab bitmap.
    return this.captureVisibleTabFrameFallback(tabId, reason);
  }

  /**
   * `chrome.tabs.captureVisibleTab` fallback. Only used for non-YouTube web
   * pages (the user's activeTab grant covers them); permission/quota/active-tab
   * errors are swallowed and simply produce no frame.
   */
  private async captureVisibleTabFrameFallback(tabId: number, reason: FrameTriggerReason): Promise<LiveFrame | null> {
    const video = this.runtime.video;
    if (!video || !isWebPageUrl(video.url) || isYouTubePageUrl(video.url)) return null;
    try {
      if (typeof chrome.tabs?.captureVisibleTab !== 'function') return null;
      let windowId: number | undefined;
      try {
        const tab = await chrome.tabs.get(tabId);
        windowId = typeof tab?.windowId === 'number' ? tab.windowId : undefined;
      } catch {
        windowId = undefined;
      }
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 72 });
      if (typeof dataUrl !== 'string' || !dataUrl.toLowerCase().startsWith('data:image/')) {
        this.addLog('content', 'info', 'Visible-tab frame fallback returned no image', String(reason));
        return null;
      }
      const mimeType = dataUrl.toLowerCase().startsWith('data:image/png') ? 'image/png' : 'image/jpeg';
      const dimensions = mimeType === 'image/jpeg' ? readJpegDataUrlDimensions(dataUrl) : null;
      const frame: LiveFrame = {
        dataUrl,
        mimeType,
        width: dimensions?.width ?? 0,
        height: dimensions?.height ?? 0,
        sizeBytes: estimateDataUrlBytes(dataUrl),
        videoTime: this.runtime.currentTime,
      };
      this.addLog(
        'content',
        'info',
        'Frame captured from visible tab fallback',
        `${reason} · ${frame.width}×${frame.height} · ${Math.round(frame.sizeBytes / 1024)} KB`,
      );
      return frame;
    } catch (error) {
      this.addLog('content', 'info', 'Visible-tab frame fallback unavailable', `${reason} · ${errorMessage(error)}`);
      return null;
    }
  }

  private async getContentState(tabId: number): Promise<ContentStateSnapshot | null> {
    const response = await this.sendContentCommand<ContentCommandResponse>(
      tabId,
      { target: 'youtube-content', type: 'GET_CONTENT_STATE' },
      2500,
    );
    if (!response || typeof response !== 'object' || !('capturedAt' in response)) return null;
    return response;
  }

  /* --------------------------- Content events ---------------------------- */

  async handleContentEventFromTab(tabId: number, event: YouTubeEvent): Promise<void> {
    await this.init();
    await this.queue.enqueue(() => this.handleContentEvent(tabId, event));
  }

  private async handleContentEvent(tabId: number, event: YouTubeEvent): Promise<void> {
    if (this.runtime.activeTabId !== tabId) return;
    if (this.runtime.state === 'IDLE') return;
    const loggable = event.type !== 'TICK' && event.type !== 'SCENE_CHANGED';
    if (loggable) {
      this.addLog('content', 'event', event.type, describeYouTubeEvent(event));
    }
    if (!this.runtime.captureAttached) return;
    if (event.type === 'VIDEO_UNLOADED') {
      await this.detachCaptureAndFlush(tabId, 'unload');
      return;
    }
    if (
      event.type !== 'VIDEO_LOADED' &&
      event.videoId !== null &&
      this.runtime.video &&
      event.videoId !== this.runtime.video.videoId
    ) {
      // Stale event from the previous video during a switch; VIDEO_LOADED owns transitions.
      return;
    }

    switch (event.type) {
      case 'VIDEO_LOADED':
        await this.handleVideoLoaded(tabId, event);
        break;
      case 'METADATA_UPDATED':
        await this.handleMetadataUpdated(event.video, event.duration);
        break;
      case 'PLAY':
        await this.handlePlay(event);
        break;
      case 'PAUSE':
        await this.handlePause(event);
        break;
      case 'SEEK':
        await this.handleSeek(event);
        break;
      case 'ENDED':
        await this.handleEnded(event);
        break;
      case 'AD_START':
        await this.handleAdStart();
        break;
      case 'AD_END':
        await this.handleAdEnd(event);
        break;
      case 'SCENE_CHANGED':
        await this.handleSceneChanged(event);
        break;
      case 'TICK':
        await this.handleTick(event);
        return; // tick handles its own throttled broadcasts
    }
    this.touch();
    this.broadcastState(true);
    this.queuePersist();
  }

  private async handleVideoLoaded(tabId: number, event: VideoLoadedEvent): Promise<void> {
    const current = this.runtime.video;
    if (current && current.videoId === event.video.videoId && this.runtime.sessionId) {
      await this.handleMetadataUpdated(event.video, event.duration);
      return;
    }
    // Switch videos: draft/save the previous session, then arm the new one on
    // the same captured tab and media stream.
    try {
      await this.flushCurrentSessionForReplacement();
    } catch (error) {
      this.addLog('background', 'warn', 'Could not flush the previous session before switching videos', errorMessage(error));
    }
    try {
      await this.activateNewVideoOnStream(tabId, {
        video: event.video,
        currentTime: event.currentTime,
        duration: event.duration || event.video.duration,
        isPlaying: event.isPlaying,
        isAd: event.isAd,
        playbackRate: event.playbackRate,
      });
    } catch (error) {
      const message = `Could not switch to the new video: ${errorMessage(error)}`;
      this.addLog('background', 'error', message);
      await this.closeCaptureQuietly().catch(() => undefined);
      this.resetToIdle(message);
      return;
    }
    this.addLog('content', 'info', `VIDEO_LOADED · switched to ${event.video.title}`);
  }

  private async handleMetadataUpdated(video: VideoMetadata, duration: number): Promise<void> {
    const r = this.runtime;
    if (!r.sessionId || !r.video || r.video.videoId !== video.videoId) return;
    const previousTitle = r.video.title;
    const previousPlaylist = r.video.playlistTitle;
    try {
      const ensured = await ensureSessionForVideo(video);
      const merged: VideoMetadata = {
        ...video,
        duration: video.duration > 0 ? video.duration : r.duration,
      };
      r.video = merged;
      r.playlistTitle = video.playlistTitle ?? ensured.playlist?.title ?? null;
      if (video.duration > 0) r.duration = video.duration;
      else if (duration > 0) r.duration = duration;
      if (previousTitle !== merged.title || previousPlaylist !== merged.playlistTitle) {
        this.addLog(
          'storage',
          'info',
          'Session metadata updated',
          `${merged.title} · ${r.playlistTitle ?? 'standalone'}`,
        );
        this.notifyLibraryChanged();
      }
    } catch (error) {
      this.addLog('storage', 'warn', 'Could not update session metadata', errorMessage(error));
    }
  }

  private async handlePlay(event: PlayEvent): Promise<void> {
    const r = this.runtime;
    if (r.isAd || r.state === 'AD_PAUSED') return;
    this.applyMediaTime(r, event.currentTime, event.duration, event.playbackRate);
    r.isPlaying = true;
    r.pauseDeadline = null;
    this.disarmPauseTimer();
    this.setClockFor(r, r.currentTime, true);
    this.pushClockSync();
    if (!r.sessionId) return;

    const ok = await this.ensureRecorderRunning(r.sessionId);
    if (ok) {
      r.state = 'LISTENING';
      r.lastError = null;
      this.addLog('background', 'info', 'Listening — audio capture running');
    } else if (r.state === 'LISTENING' || r.state === 'GENERATING' || r.state === 'SAVED' || r.state === 'ARMED') {
      r.state = r.noteCount > 0 ? 'SAVED' : 'ARMED';
    }
  }

  private async handlePause(event: { currentTime: number; duration: number; playbackRate?: number }): Promise<void> {
    const r = this.runtime;
    if (r.isAd || r.state === 'AD_PAUSED') return;
    this.applyMediaTime(r, event.currentTime, event.duration, event.playbackRate ?? r.playbackRate);
    r.isPlaying = false;
    if (!r.sessionId) return;
    if (r.state === 'ARMED') {
      this.setClockFor(r, r.currentTime, false);
      this.pushClockSync();
      return;
    }
    if (r.state === 'PAUSED_BUFFERING') {
      // Already buffering a pause (auto-draft timer pending, or manual mode with no
      // deadline): duplicate pause events must not re-arm or re-log.
      this.setClockFor(r, r.currentTime, false);
      this.pushClockSync();
      return;
    }
    if (r.state === 'SAVED' && !r.isPlaying) {
      // Duplicate pause after a note was already saved; nothing new to buffer.
      this.setClockFor(r, r.currentTime, false);
      this.pushClockSync();
      return;
    }
    await this.beginPauseBuffering(r.sessionId);
  }

  private async beginPauseBuffering(sessionId: string): Promise<void> {
    const r = this.runtime;
    if (r.sessionId !== sessionId) return;
    this.applyMediaTime(r, r.currentTime, r.duration, r.playbackRate);
    r.isPlaying = false;
    this.setClockFor(r, r.currentTime, false);
    this.pushClockSync();
    await this.pauseRecorderIfAny();
    await markSessionPaused(sessionId).catch(() => undefined);
    r.state = 'PAUSED_BUFFERING';
    const thresholdMs = this.effectivePauseThresholdMs();
    if (thresholdMs === null) {
      this.disarmPauseTimer();
      r.pauseDeadline = null;
      this.addLog(
        'background',
        'info',
        'Pause detected — automatic drafting is off (manual). Press play to resume or Generate Now.',
      );
      return;
    }
    const deadline = Date.now() + thresholdMs;
    this.armPauseTimer(sessionId, deadline);
    this.addLog(
      'background',
      'info',
      `Pause detected — note generation in ${(thresholdMs / 1000).toFixed(0)}s unless playback resumes`,
    );
  }

  /** User cancelled a pending auto-draft: keep the paused capture and dirty chunks, drop the timer. */
  private async handleCancelPendingFlush(tabId: number): Promise<CommandResult<EngineSnapshot>> {
    return this.queue.enqueue(async () => {
      const r = this.runtime;
      if (r.activeTabId !== tabId) {
        return failure<EngineSnapshot>('NOT_ACTIVE_TAB', 'There is no listening session on this tab.');
      }
      if (!r.sessionId) {
        return failure<EngineSnapshot>('NO_SESSION', 'No pending auto-draft to cancel.');
      }
      if (r.state !== 'PAUSED_BUFFERING' || r.pauseDeadline === null) {
        return failure<EngineSnapshot>('NO_SESSION', 'No pending auto-draft to cancel.');
      }
      this.disarmPauseTimer();
      r.pauseDeadline = null;
      r.state = 'ARMED';
      this.addLog('background', 'info', 'Pending auto-draft cancelled by user — press play to resume or Generate Now.');
      this.touch();
      this.broadcastState(true);
      this.queuePersist();
      return { ok: true, data: this.getSnapshot() };
    });
  }

  private async handleSeek(event: { currentTime: number; duration: number; isPlaying: boolean }): Promise<void> {
    const r = this.runtime;
    if (r.isAd || r.state === 'AD_PAUSED') return;
    this.applyMediaTime(r, event.currentTime, event.duration, r.playbackRate);
    this.setClockFor(r, r.currentTime, event.isPlaying);
    this.pushClockSync();
    if (event.isPlaying && r.isPlaying !== true && r.sessionId) {
      // A seek that started playback without an observed PLAY event.
      r.isPlaying = true;
      r.pauseDeadline = null;
      this.disarmPauseTimer();
      const ok = await this.ensureRecorderRunning(r.sessionId);
      if (ok) r.state = 'LISTENING';
    }
  }

  private async handleEnded(event: { currentTime: number; duration: number }): Promise<void> {
    const r = this.runtime;
    if (r.isAd || r.state === 'AD_PAUSED') return;
    const endTime = event.duration > 0 ? Math.max(event.currentTime, event.duration) : event.currentTime;
    this.applyMediaTime(r, endTime, event.duration, r.playbackRate);
    r.isPlaying = false;
    this.disarmPauseTimer();
    r.pauseDeadline = null;
    this.setClockFor(r, r.currentTime, false);
    this.pushClockSync();
    if (!r.sessionId) return;

    if (this.hasInFlightGeneration(r.sessionId)) {
      await this.stopRecorderForFlush();
      await this.refreshRuntimeStats(r.sessionId);
      this.pendingAutoFlushReason = 'ended';
      r.state = 'GENERATING';
      this.addLog('background', 'info', 'Video ended while a draft was generating; final chunks will be drafted next');
      return;
    }
    await markSessionPaused(r.sessionId).catch(() => undefined);
    const result = await this.triggerFlush('ended', { force: false });
    if (!result.ok) r.state = 'SAVED';
  }

  private async handleTick(event: {
    currentTime: number;
    duration: number;
    isPlaying: boolean;
    isAd: boolean;
    playbackRate: number;
  }): Promise<void> {
    const r = this.runtime;
    if (!r.sessionId || !r.video) return;

    if (event.isAd) {
      if (!r.isAd) {
        await this.handleAdStart();
        this.addLog('content', 'event', 'AD_START', 'Detected from playback tick');
        this.broadcastState(true);
        this.queuePersist();
      }
      return;
    }
    if (r.isAd || r.state === 'AD_PAUSED') {
      await this.handleAdEnd({
        currentTime: event.currentTime,
        duration: event.duration,
        isPlaying: event.isPlaying,
      });
      this.addLog('content', 'event', 'AD_END', 'Detected from playback tick');
      this.broadcastState(true);
      this.queuePersist();
      return;
    }

    this.applyMediaTime(r, event.currentTime, event.duration, event.playbackRate);
    r.clock = createClock({
      videoTime: r.currentTime,
      duration: r.duration,
      isPlaying: event.isPlaying,
      playbackRate: normalizeRate(r.playbackRate),
      syncedAtWall: Date.now(),
    });

    const needsRecorderWhilePlaying =
      event.isPlaying && (r.state === 'ARMED' || r.state === 'SAVED' || r.state === 'PAUSED_BUFFERING');

    if (needsRecorderWhilePlaying) {
      r.isPlaying = true;
      r.pauseDeadline = null;
      this.disarmPauseTimer();
      const ok = await this.ensureRecorderRunning(r.sessionId);
      if (ok) {
        r.state = 'LISTENING';
        r.lastError = null;
      } else {
        r.state = r.noteCount > 0 ? 'SAVED' : 'ARMED';
      }
    } else if (!event.isPlaying && r.state === 'LISTENING') {
      // Missed PAUSE event fallback (ENDED has its own event and would already
      // have moved the state to GENERATING/SAVED).
      this.applyMediaTime(r, event.currentTime, event.duration, event.playbackRate);
      await this.beginPauseBuffering(r.sessionId);
    } else {
      r.isPlaying = event.isPlaying;
    }

    if (r.state === 'LISTENING' && event.isPlaying && !r.isAd) {
      const sinceLastFrame = r.currentTime - r.lastAutoFrameVideoTime;
      const seekedBackwards = r.currentTime + PERIODIC_FRAME_INTERVAL_SECONDS < r.lastAutoFrameVideoTime;
      if (sinceLastFrame >= PERIODIC_FRAME_INTERVAL_SECONDS || seekedBackwards) {
        await this.maybeCaptureAutoFrame('periodic', r.currentTime);
      }
    }

    this.pushClockSync();
    this.broadcastState(false);
    const now = Date.now();
    if (now - this.lastTickPersistAt > 1000) {
      this.lastTickPersistAt = now;
      this.queuePersist();
    }
  }

  private async handleSceneChanged(event: SceneChangedEvent): Promise<void> {
    const r = this.runtime;
    if (!r.captureAttached || !r.sessionId || r.isAd || r.state !== 'LISTENING' || !r.isPlaying) return;
    await this.maybeCaptureAutoFrame('scene_change', event.currentTime);
  }

  /**
   * Grabs one frame from the active content tab and stores it as an ambient
   * (periodic or scene-change) frame. Called only from inside the state queue
   * while playback is active; throttled by wall time and a per-session cap.
   * If capture or persistence fails, playback/generation are unaffected.
   */
  private async maybeCaptureAutoFrame(
    reason: Extract<FrameTriggerReason, 'periodic' | 'scene_change'>,
    hintTime: number,
  ): Promise<boolean> {
    const r = this.runtime;
    if (!r.captureAttached || !r.sessionId || !r.video || r.isAd || r.activeTabId === null) return false;
    if (r.state !== 'LISTENING' || !r.isPlaying) return false;
    if (r.autoFrameCount >= MAX_AUTO_FRAMES_PER_SESSION) return false;

    const now = Date.now();
    // Scene-change bursts are throttled by wall time; periodic sampling is
    // already gated by video-content time and must keep its ~18s cadence even
    // at high playback rates or after a seek.
    if (reason === 'scene_change' && now - r.lastAutoFrameAtWall < AUTO_FRAME_MIN_GAP_MS) return false;
    const hint = normalizeNonNegative(hintTime, r.currentTime);
    if (reason === 'periodic') {
      const sinceLast = hint - r.lastAutoFrameVideoTime;
      const seekedBackwards = hint + PERIODIC_FRAME_INTERVAL_SECONDS < r.lastAutoFrameVideoTime;
      if (sinceLast < PERIODIC_FRAME_INTERVAL_SECONDS && !seekedBackwards) return false;
    }

    const sessionId = r.sessionId;
    const tabId = r.activeTabId;
    const epoch = r.epoch;
    const frame = await this.requestFrameFromContent(tabId, reason);
    if (this.runtime.sessionId !== sessionId || this.runtime.activeTabId !== tabId || this.runtime.epoch !== epoch) {
      return false;
    }
    const current = this.runtime;
    if (!frame) {
      // Remember the failed attempt so ticks/scene bursts do not hammer capture.
      current.lastAutoFrameAtWall = Date.now();
      if (reason === 'periodic') current.lastAutoFrameVideoTime = hint;
      current.updatedAt = Date.now();
      return false;
    }

    try {
      const saved = await addFrame({
        sessionId,
        timestamp: normalizeNonNegative(frame.videoTime, hint),
        dataUrl: frame.dataUrl,
        mimeType: frame.mimeType,
        width: frame.width,
        height: frame.height,
        sizeBytes: frame.sizeBytes,
        triggerReason: reason,
      });
      if (this.runtime.sessionId !== sessionId || this.runtime.activeTabId !== tabId || this.runtime.epoch !== epoch) {
        return false;
      }
      const runtime = this.runtime;
      runtime.lastAutoFrameAtWall = Date.now();
      runtime.lastAutoFrameVideoTime = saved.timestamp;
      runtime.autoFrameCount += 1;
      runtime.updatedAt = Date.now();
      this.addLog(
        'content',
        'info',
        reason === 'periodic' ? 'Saved periodic frame' : 'Saved scene-change frame',
        `${formatTimestamp(saved.timestamp)} · ${saved.width}×${saved.height} · ${Math.round(saved.sizeBytes / 1024)} KB`,
      );
      this.notifyLibraryChanged();
      this.broadcastState(false);
      this.queuePersist();
      return true;
    } catch (error) {
      this.addLog('storage', 'warn', 'Could not save automatic frame', errorMessage(error));
      current.lastAutoFrameAtWall = Date.now();
      return false;
    }
  }

  private applyMediaTime(r: InternalRuntime, currentTime: number, duration: number, playbackRate: number): void {
    r.currentTime = Math.max(0, normalizeNonNegative(currentTime, r.currentTime));
    const nextDuration = normalizeNonNegative(duration, 0);
    if (nextDuration > 0) r.duration = nextDuration;
    r.playbackRate = normalizeRate(playbackRate);
    r.updatedAt = Date.now();
  }

  /* ------------------------------- Ads ----------------------------------- */

  private async handleAdStart(): Promise<void> {
    const r = this.runtime;
    if (!r.captureAttached || !r.sessionId) return;
    if (r.isAd && r.state === 'AD_PAUSED') return;
    if (!r.isAd) {
      r.preAdState = r.state === 'AD_PAUSED' ? 'ARMED' : r.state;
    }
    r.isAd = true;
    r.isPlaying = false;
    this.disarmPauseTimer();
    r.pauseDeadline = null;
    this.setClockFor(r, r.currentTime, false);
    await this.pauseRecorderIfAny();
    r.state = 'AD_PAUSED';
    this.addLog('background', 'info', 'Ad break detected — buffering paused', 'Offscreen recorder paused; session timestamps frozen');
  }

  private async handleAdEnd(event: Pick<AdEndEvent, 'currentTime' | 'duration' | 'isPlaying'>): Promise<void> {
    const r = this.runtime;
    if (!r.captureAttached || !r.sessionId) return;
    const wasAd = r.isAd || r.state === 'AD_PAUSED';
    if (!wasAd) return;
    r.isAd = false;
    const preAdState = r.preAdState;
    r.preAdState = null;
    this.applyMediaTime(r, event.currentTime, event.duration, r.playbackRate);
    r.isPlaying = event.isPlaying;
    this.setClockFor(r, r.currentTime, event.isPlaying);

    if (event.isPlaying) {
      const ok = await this.ensureRecorderRunning(r.sessionId);
      r.state = ok ? 'LISTENING' : r.noteCount > 0 ? 'SAVED' : 'ARMED';
    } else if (this.hasInFlightGeneration(r.sessionId)) {
      r.state = 'GENERATING';
    } else if (preAdState === 'ARMED') {
      r.state = 'ARMED';
    } else if (preAdState === 'PAUSED_BUFFERING' || preAdState === 'LISTENING') {
      // The ad started mid-debounce or the user paused during the ad.
      await this.beginPauseBuffering(r.sessionId);
    } else {
      r.state = 'SAVED';
    }
    this.pushClockSync();
    this.addLog('background', 'info', 'Ad break ended — playback tracking resumed');
  }

  /* ----------------------- Video / session switching --------------------- */

  private async switchToNewVideo(tabId: number, loaded: LoadedSnapshot): Promise<void> {
    const video = loaded.video;
    const sessionId = sessionIdForVideo(video.videoId);
    const now = Date.now();
    const adShowing = loaded.isAd;
    const startRecording = loaded.isPlaying && !adShowing;

    // Offscreen stream is still alive from the previous video/session. Start
    // recording (if playing) before touching IndexedDB so audio is not missed.
    let data: SessionRuntimeData;
    try {
      const ensured = await this.ensureSessionWithDefaults(video, sessionId);
      const loadedData = await this.loadSessionRuntimeData(ensured.session.id);
      if (!loadedData) throw new Error('Session disappeared after creation');
      data = loadedData;
    } catch (error) {
      this.addLog('storage', 'error', 'Could not prepare session for video', errorMessage(error));
      throw error;
    }

    const initialClock = createClock({
      videoTime: normalizeNonNegative(loaded.currentTime),
      duration: loaded.duration || video.duration,
      isPlaying: startRecording,
      playbackRate: normalizeRate(loaded.playbackRate),
      syncedAtWall: now,
    });

    const newRuntime: InternalRuntime = {
      ...createFreshRuntime(this.runtime.epoch),
      activeTabId: tabId,
      state: adShowing ? 'AD_PAUSED' : startRecording ? 'LISTENING' : 'ARMED',
      captureAttached: true,
      sessionId,
      video: { ...video, duration: video.duration > 0 ? video.duration : loaded.duration },
      playlistTitle: video.playlistTitle ?? data.playlist?.title ?? null,
      currentTime: initialClock.videoTime,
      duration: initialClock.duration || video.duration,
      playbackRate: initialClock.playbackRate,
      isPlaying: startRecording,
      isAd: adShowing,
      preAdState: adShowing ? 'ARMED' : null,
      pauseDeadline: null,
      chunkCount: data.chunkCount,
      notedChunkCount: data.latestNote?.chunkCount ?? 0,
      bufferedSeconds: data.bufferedSeconds,
      dirtyChunks: data.dirty,
      lastAutoFrameVideoTime: initialClock.videoTime,
      lastAutoFrameAtWall: 0,
      autoFrameCount: data.autoFrameCount,
      noteCount: data.notes.length,
      latestNoteVersion: data.latestNote?.version ?? null,
      currentNoteId: data.latestNote?.id ?? null,
      startedAt: now,
      updatedAt: now,
      latestTranscript: data.latestTranscript,
      detectedLanguage: normalizeDetectedLanguage(data.session.detectedLanguage),
      pauseThresholdSeconds: this.pauseThresholdViewValue(),
      clock: initialClock,
    };
    this.runtime = newRuntime;
    this.pendingAutoFlushReason = null;
    this.disarmPauseTimer();
    this.lastTabActivatedAt.set(tabId, now);

    if (startRecording) {
      const ok = await this.ensureRecorderRunning(sessionId);
      if (!ok) newRuntime.state = 'ARMED';
    } else if (adShowing) {
      await this.pauseRecorderIfAny();
    }

    this.addLog(
      'background',
      'info',
      `Now tracking ${video.title}`,
      `${sessionId}${newRuntime.playlistTitle ? ` · playlist ${newRuntime.playlistTitle}` : ' · standalone'}`,
    );
    this.notifyLibraryChanged();
    this.broadcastState(true);
    this.queuePersist();
  }

  /** Called before activating a new video on the same captured stream. */
  private async flushCurrentSessionForReplacement(): Promise<void> {
    const r = this.runtime;
    const sessionId = r.sessionId;
    this.disarmPauseTimer();
    r.pauseDeadline = null;
    this.pendingAutoFlushReason = null;
    if (sessionId) {
      this.freezeClockForFlush(r);
      await this.pushClockSync();
    }
    r.captureAttached = false;
    r.isPlaying = false;
    r.isAd = false;
    r.preAdState = null;
    if (!sessionId) return;

    await this.stopRecorderForFlush();
    const [, , latest] = await Promise.all([
      this.refreshRuntimeStats(sessionId),
      markSessionPaused(sessionId).catch(() => undefined),
      getLatestNote(sessionId).catch(() => null),
    ]);
    r.dirtyChunks = r.chunkCount > 0 && (latest === null || r.chunkCount > latest.chunkCount);
    if (!this.hasInFlightGeneration(sessionId) && (r.dirtyChunks || r.noteCount === 0)) {
      try {
        const result = await this.triggerFlush('switch', { force: false });
        if (!result.ok) r.state = 'SAVED';
      } catch (error) {
        this.addLog('background', 'warn', 'Could not start draft for previous session during video switch', errorMessage(error));
        r.state = 'SAVED';
      }
    }
  }

  private async activateNewVideoOnStream(tabId: number, loaded: LoadedSnapshot): Promise<void> {
    await this.switchToNewVideo(tabId, loaded);
  }

  /* -------------------------- Start / stop flows ------------------------- */

  private async handleStartListening(tabId: number, suppliedStreamId?: string): Promise<CommandResult<EngineSnapshot>> {
    await this.init();
    let tab: chrome.tabs.Tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (error) {
      return failure('NOT_FOUND', `Tab ${tabId} was not found: ${errorMessage(error)}`);
    }
    if (!tab.url || !isWebPageUrl(tab.url)) {
      return failure(
        'NOT_YOUTUBE_TAB',
        'Open a video page in your browser (YouTube or any other video website) before starting Benchmate.',
      );
    }

    const observerStatus = await this.ensureContentObserver(tabId);
    if (observerStatus === 'unavailable') {
      return failure('CONTENT_SCRIPT_UNAVAILABLE', CONTENT_SCRIPT_UNAVAILABLE_MESSAGE);
    }
    const snapshot = await this.getContentState(tabId);
    if (!snapshot) {
      return failure('CONTENT_SCRIPT_UNAVAILABLE', CONTENT_SCRIPT_UNAVAILABLE_MESSAGE);
    }
    if (!snapshot.video || !snapshot.video.videoId) {
      return failure('NO_ACTIVE_VIDEO', 'No active video was found on this tab. Play a video first, then try again.');
    }
    const loaded: LoadedSnapshot = {
      video: snapshot.video,
      currentTime: normalizeNonNegative(snapshot.currentTime),
      duration: normalizeNonNegative(snapshot.duration, 0) || snapshot.video.duration,
      isPlaying: snapshot.isPlaying === true,
      isAd: snapshot.isAd === true,
      playbackRate: normalizeRate(snapshot.playbackRate),
    };

    let streamId = suppliedStreamId;
    if (!streamId) {
      try {
        // With a targetTabId, the stream must be consumed by an offscreen document
        // and the call needs a user gesture invoked on the extension.
        streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
      } catch (error) {
        const message = errorMessage(error);
        if (/invoked|gesture|activeTab|permission|user/i.test(message)) {
          return failure(
            'GESTURE_REQUIRED',
            `Chrome needs a direct click gesture to capture this tab (${message}). Click Start again; the side panel will retry with a gesture-bound stream id.`,
          );
        }
        return failure('CAPTURE_FAILED', `Chrome could not start tab capture (${message}).`);
      }
    }
    if (!streamId) return failure('CAPTURE_FAILED', 'Chrome did not return a tab capture stream id.');

    return this.queue.enqueue(() => this.startListeningWithStream(tabId, streamId, loaded));
  }

  private async startListeningWithStream(
    tabId: number,
    streamId: string,
    loaded: LoadedSnapshot,
  ): Promise<CommandResult<EngineSnapshot>> {
    const video = loaded.video;
    const sessionId = sessionIdForVideo(video.videoId);
    const now = Date.now();
    const adShowing = loaded.isAd;
    const startRecording = loaded.isPlaying && !adShowing;
    const initialClock = createClock({
      videoTime: loaded.currentTime,
      duration: loaded.duration || video.duration,
      isPlaying: startRecording,
      playbackRate: loaded.playbackRate,
      syncedAtWall: now,
    });

    // 1. Gracefully retire any previous capture/session. A dirty previous
    //    session gets its note drafted asynchronously on the generation chain.
    if (this.runtime.activeTabId !== null || this.runtime.captureAttached || this.runtime.sessionId !== null) {
      if (this.runtime.activeTabId !== null && this.runtime.captureAttached) {
        void this.sendContentObserving(this.runtime.activeTabId, false);
      }
      await this.flushCurrentSessionForReplacement();
      this.disarmPauseTimer();
      this.pendingAutoFlushReason = null;
    }

    // 2. Fresh offscreen document + media capture. The session row is created
    //    only after capture starts so a rejected capture does not leave an empty
    //    session in the library.
    try {
      await closeOffscreenDocument();
      await ensureOffscreenDocument();
    } catch (error) {
      const message = `Could not create the offscreen recorder: ${errorMessage(error)}`;
      this.addLog('offscreen', 'error', message);
      this.resetToIdle(message);
      return failure('OFFSCREEN_UNAVAILABLE', message);
    }

    try {
      const command: OffscreenCommand = {
        target: 'offscreen',
        command: 'START_CAPTURE',
        streamId,
        sessionId,
        clock: initialClock,
        startRecording,
        timesliceMs: AUDIO_TIMESLICE_MS,
      };
      await this.startOffscreenCapture(command);
    } catch (error) {
      const message = `Tab capture could not start: ${errorMessage(error)}`;
      this.addLog('offscreen', 'error', message);
      await closeOffscreenDocument().catch(() => undefined);
      this.resetToIdle(message);
      return failure('CAPTURE_FAILED', message);
    }

    // 3. Session row + playlist association + stats.
    let data: SessionRuntimeData;
    try {
      const ensured = await this.ensureSessionWithDefaults(video, sessionId);
      const loadedData = await this.loadSessionRuntimeData(ensured.session.id);
      if (!loadedData) throw new Error('Session disappeared after creation');
      data = loadedData;
    } catch (error) {
      const message = `Could not initialize the session store: ${errorMessage(error)}`;
      this.addLog('storage', 'error', message);
      await this.closeCaptureQuietly();
      this.resetToIdle(message);
      return failure('INTERNAL_ERROR', message);
    }

    const newRuntime: InternalRuntime = {
      ...createFreshRuntime(this.runtime.epoch),
      activeTabId: tabId,
      state: adShowing ? 'AD_PAUSED' : startRecording ? 'LISTENING' : 'ARMED',
      captureAttached: true,
      sessionId,
      video: { ...video, duration: video.duration > 0 ? video.duration : loaded.duration },
      playlistTitle: video.playlistTitle ?? data.playlist?.title ?? null,
      currentTime: loaded.currentTime,
      duration: loaded.duration || video.duration,
      playbackRate: loaded.playbackRate,
      isPlaying: startRecording,
      isAd: adShowing,
      preAdState: adShowing ? 'ARMED' : null,
      pauseDeadline: null,
      chunkCount: data.chunkCount,
      notedChunkCount: data.latestNote?.chunkCount ?? 0,
      bufferedSeconds: data.bufferedSeconds,
      dirtyChunks: data.dirty,
      lastAutoFrameVideoTime: initialClock.videoTime,
      lastAutoFrameAtWall: 0,
      autoFrameCount: data.autoFrameCount,
      noteCount: data.notes.length,
      latestNoteVersion: data.latestNote?.version ?? null,
      currentNoteId: data.latestNote?.id ?? null,
      startedAt: now,
      updatedAt: now,
      latestTranscript: data.latestTranscript,
      detectedLanguage: normalizeDetectedLanguage(data.session.detectedLanguage),
      pauseThresholdSeconds: this.pauseThresholdViewValue(),
      clock: initialClock,
      epoch: this.runtime.epoch,
    };
    this.runtime = newRuntime;
    this.pendingAutoFlushReason = null;
    this.disarmPauseTimer();
    this.lastTabActivatedAt.set(tabId, now);

    // 4. Tell the content observer to stream events for this tab.
    await this.sendContentObserving(tabId, true);

    this.addLog(
      'background',
      'info',
      `Listening started on tab ${tabId}: ${video.title}`,
      `${sessionId}${newRuntime.playlistTitle ? ` · playlist ${newRuntime.playlistTitle}` : ' · standalone'}${initialClock.isPlaying ? '' : ' · waiting for play'}`,
    );
    this.addLog('offscreen', 'info', startRecording ? 'Audio capture started' : 'Capture stream ready — waiting for play');
    this.notifyLibraryChanged();
    this.broadcastState(true);
    this.queuePersist();
    return { ok: true, data: this.getSnapshot() };
  }

  /**
   * Right after chrome.offscreen.createDocument resolves, the new document can
   * still be a few milliseconds from registering its message listener. Retry
   * only connection failures; real getUserMedia/capture errors surface at once.
   */
  private async startOffscreenCapture(
    command: Extract<OffscreenCommand, { command: 'START_CAPTURE' }>,
  ): Promise<void> {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await requestOffscreen<OffscreenStartData>(command);
        return;
      } catch (error) {
        lastError = error;
        const retryable = /Receiving end does not exist|Could not establish connection|Offscreen document unreachable|did not respond/i.test(
          errorMessage(error),
        );
        if (!retryable || attempt === 2) throw error;
        await new Promise<void>((resolve) => setTimeout(resolve, 180 * (attempt + 1)));
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private async closeCaptureQuietly(): Promise<void> {
    const command: OffscreenCommand = { target: 'offscreen', command: 'STOP_CAPTURE' };
    try {
      await requestOffscreen(command);
    } catch {
      // best effort
    }
    await closeOffscreenDocument();
  }

  private resetToIdle(error: string | null): void {
    const epoch = this.runtime.epoch;
    const fresh = createFreshRuntime(epoch);
    fresh.updatedAt = Date.now();
    fresh.lastError = error;
    fresh.pauseThresholdSeconds = this.pauseThresholdViewValue();
    this.runtime = fresh;
    this.pendingAutoFlushReason = null;
    this.disarmPauseTimer();
    this.broadcastState(true);
    this.queuePersist();
  }

  private async handleStopListening(tabId: number): Promise<CommandResult<EngineSnapshot>> {
    await this.init();
    return this.queue.enqueue(async () => {
      const r = this.runtime;
      if (r.activeTabId !== tabId || !r.sessionId) {
        return failure<EngineSnapshot>('NOT_ACTIVE_TAB', 'There is no listening session on this tab.');
      }
      if (!r.captureAttached) {
        if (r.state === 'SAVED' || r.state === 'GENERATING' || r.state === 'IDLE') {
          return { ok: true, data: this.getSnapshot() };
        }
        return failure<EngineSnapshot>('NOT_ACTIVE_TAB', 'Capture is not attached to this tab.');
      }
      const videoTitle = r.video?.title ?? 'video';
      await this.detachCaptureAndFlush(tabId, 'stop');
      this.addLog('background', 'info', `Stopped listening: ${videoTitle}`, r.state === 'GENERATING' ? 'Drafting final note…' : 'Session saved');
      this.broadcastState(true);
      this.queuePersist();
      return { ok: true, data: this.getSnapshot() };
    });
  }

  /** Detach capture, stop the stream, then flush buffered audio if needed. Used by Stop, tab-close and URL-leave. */
  private async detachCaptureAndFlush(tabId: number, reason: 'stop' | 'unload'): Promise<void> {
    const r = this.runtime;
    const sessionId = r.sessionId;
    this.disarmPauseTimer();
    r.pauseDeadline = null;
    this.pendingAutoFlushReason = null;
    if (sessionId) {
      this.freezeClockForFlush(r);
      await this.pushClockSync();
    }
    r.captureAttached = false;
    r.isPlaying = false;
    r.isAd = false;
    r.preAdState = null;
    if (!sessionId) {
      r.state = 'SAVED';
      return;
    }

    void this.sendContentObserving(tabId, false);
    try {
      await requestOffscreen<OffscreenStopData>({ target: 'offscreen', command: 'STOP_CAPTURE' });
    } catch (error) {
      this.addLog('offscreen', 'warn', 'Could not stop the offscreen capture cleanly', errorMessage(error));
    }
    await closeOffscreenDocument();
    await this.refreshRuntimeStats(sessionId);
    await markSessionPaused(sessionId).catch(() => undefined);

    if (this.hasInFlightGeneration(sessionId)) {
      r.state = 'GENERATING';
      if (r.dirtyChunks) this.pendingAutoFlushReason = reason;
      this.addLog('background', 'info', 'Stop requested while a draft is still generating; remaining chunks will be drafted next');
      return;
    }
    const result = await this.triggerFlush(reason, { force: false });
    if (!result.ok) r.state = 'SAVED';
  }

  /* --------------------------- Offscreen events -------------------------- */

  async handleOffscreenEvent(event: OffscreenEvent): Promise<void> {
    await this.init();
    await this.queue.enqueue(() => this.processOffscreenEvent(event));
  }

  private async processOffscreenEvent(event: OffscreenEvent): Promise<void> {
    switch (event.type) {
      case 'AUDIO_CHUNK_STORED':
        await this.processStoredChunk(event.chunk);
        break;
      case 'RECORDER_STARTED':
        break;
      case 'RECORDER_STOPPED':
        if (event.reason === 'error') this.addLog('offscreen', 'warn', 'Recorder stopped after an error', event.runId);
        break;
      case 'TRACK_ENDED':
        await this.handleTrackEnded();
        break;
      case 'OFFSCREEN_ERROR':
        this.runtime.lastError = event.message;
        this.addLog('offscreen', event.fatal ? 'error' : 'warn', event.message);
        this.broadcastState(true);
        this.queuePersist();
        break;
    }
  }

  private async processStoredChunk(chunk: AudioChunkSummary): Promise<void> {
    try {
      const result = await applyChunkStats(
        chunk.sessionId,
        { startTime: chunk.startTime, endTime: chunk.endTime },
        chunk.id,
      );
      const r = this.runtime;
      if (r.sessionId === chunk.sessionId) {
        const wasBelowVisibilityThreshold = this.isBelowVisibilityThreshold(r.bufferedSeconds);
        r.chunkCount = result.chunkCount;
        r.bufferedSeconds = result.session?.totalBufferedSeconds ?? r.bufferedSeconds;
        r.dirtyChunks = r.chunkCount > this.coveredChunkCount(chunk.sessionId);
        r.updatedAt = Date.now();
        // A hidden session that just crossed the threshold while still listening
        // is now visible in the library even before its first note is drafted.
        if (wasBelowVisibilityThreshold && !this.isBelowVisibilityThreshold(r.bufferedSeconds)) {
          this.notifyLibraryChanged();
        }
        this.scheduleBroadcast();
        this.queuePersist();
      }
      // Rolling transcription: transcribe each stored chunk on its own, outside
      // the state queue, so live preview/language appear without waiting for a draft.
      if (this.settings.liveAppend) {
        this.scheduleRollingTranscription(chunk.sessionId, chunk.id);
      }
    } catch (error) {
      this.addLog('storage', 'warn', 'Could not update chunk stats', errorMessage(error));
    }
  }

  private async handleTrackEnded(): Promise<void> {
    const r = this.runtime;
    if (!r.captureAttached || r.activeTabId === null) return;
    const tabId = r.activeTabId;
    this.addLog('offscreen', 'warn', 'Captured tab audio track ended — finishing session');
    await this.detachCaptureAndFlush(tabId, 'unload');
    this.broadcastState(true);
    this.queuePersist();
  }

  /* ------------------------------ Commands ------------------------------- */

  async handleCommand(command: BackgroundCommand): Promise<CommandResult<unknown>> {
    await this.init();
    switch (command.type) {
      case 'GET_ENGINE_STATE':
        return { ok: true, data: this.getSnapshot() };
      case 'START_LISTENING':
        return this.handleStartListening(command.tabId, command.streamId);
      case 'STOP_LISTENING':
        return this.handleStopListening(command.tabId);
      case 'GENERATE_NOW':
        return this.handleGenerateNow(command.tabId);
      case 'CAPTURE_FRAME_NOW':
        return this.handleCaptureFrameNow(command.tabId);
      case 'GET_LIBRARY':
        return this.handleGetLibrary();
      case 'GET_SESSION_DETAIL':
        return this.handleGetSessionDetail(command.sessionId);
      case 'EXPORT_VIDEO':
        return this.handleExportVideo(command.sessionId, command.format);
      case 'EXPORT_PLAYLIST':
        return this.handleExportPlaylist(command.playlistId, command.format);
      case 'CLEAR_STORAGE':
        return this.handleClearStorage();
      case 'CANCEL_PENDING_FLUSH':
        return this.handleCancelPendingFlush(command.tabId);
      case 'SETTINGS_UPDATED':
        return this.handleSettingsUpdated(command.settings);
      case 'SET_SESSION_OPTIONS':
        return this.handleSetSessionOptions(command.sessionId, command.patch);
      case 'REGENERATE_NOTE':
        return this.handleRegenerateNote(command.sessionId, {
          noteLanguage: command.noteLanguage,
          transcriptMode: command.transcriptMode,
        });
      default: {
        const exhaustive: never = command;
        return failure('INTERNAL_ERROR', `Unsupported command: ${JSON.stringify(exhaustive)}`);
      }
    }
  }

  private async handleGenerateNow(tabId: number): Promise<CommandResult<EngineSnapshot>> {
    const initial = this.runtime;
    if (initial.activeTabId !== tabId || !initial.sessionId) {
      return failure('NO_SESSION', 'Start listening on this tab before generating a note.');
    }
    if (initial.state === 'GENERATING' || this.hasInFlightGeneration(initial.sessionId)) {
      return failure('BUSY', 'A note is already being generated for this session.');
    }

    return this.queue.enqueue(async () => {
      const r = this.runtime;
      if (r.activeTabId !== tabId || !r.sessionId) {
        return failure<EngineSnapshot>('NO_SESSION', 'The listening session ended before generation could start.');
      }
      if (this.hasInFlightGeneration(r.sessionId)) {
        return failure<EngineSnapshot>('BUSY', 'A note is already being generated for this session.');
      }
      this.disarmPauseTimer();
      r.pauseDeadline = null;

      if (r.captureAttached && !r.isAd) {
        // Flush whatever the recorder has before snapshotting the session.
        this.freezeClockForFlush(r);
        await this.pushClockSync();
        await this.stopRecorderForFlush();
      }
      const result = await this.triggerFlush('manual', { force: true });
      if (!result.ok) {
        this.touch();
        this.broadcastState(true);
        this.queuePersist();
        return failure<EngineSnapshot>(result.code, result.message);
      }
      this.addLog('background', 'info', 'Manual note generation started');
      this.touch();
      this.broadcastState(true);
      this.queuePersist();
      return { ok: true, data: this.getSnapshot() };
    });
  }

  /* ----------------------- Settings / session options -------------------- */

  private async handleSettingsUpdated(settings: AppSettings): Promise<CommandResult<EngineSnapshot>> {
    // Persist first so a settings message from the UI is enough on its own
    // (saveSettings normalizes + writes chrome.storage.local, never logs the key).
    try {
      await saveSettings(settings ?? {});
    } catch {
      // Runtime settings still apply even if persistence is unavailable.
    }
    return this.queue.enqueue(async () => {
      this.applySettings(settings);
      this.broadcastState(true);
      this.queuePersist();
      return { ok: true as const, data: this.getSnapshot() };
    });
  }

  private validateSessionOptions(input: {
    transcriptMode?: unknown;
    noteLanguage?: unknown;
    inputLanguageOverride?: unknown;
  }): { ok: true; patch: SessionOptionsPatch } | { ok: false; message: string } {
    const patch: SessionOptionsPatch = {};
    if (input.transcriptMode !== undefined) {
      if (typeof input.transcriptMode !== 'string' || !TRANSCRIPT_MODES.has(input.transcriptMode)) {
        return { ok: false, message: 'transcriptMode must be one of: codemix, translate, translit.' };
      }
      patch.transcriptMode = input.transcriptMode as TranscriptMode;
    }
    if (input.noteLanguage !== undefined) {
      if (typeof input.noteLanguage !== 'string' || input.noteLanguage.trim().length === 0) {
        return { ok: false, message: 'noteLanguage must be a non-empty language code.' };
      }
      patch.noteLanguage = input.noteLanguage.trim();
    }
    if (input.inputLanguageOverride !== undefined) {
      if (
        typeof input.inputLanguageOverride !== 'string' ||
        input.inputLanguageOverride.trim().length === 0
      ) {
        return { ok: false, message: 'inputLanguageOverride must be "auto" or a language code.' };
      }
      patch.inputLanguageOverride = input.inputLanguageOverride.trim();
    }
    return { ok: true, patch };
  }

  private async handleSetSessionOptions(
    sessionId: string,
    patch: { transcriptMode?: TranscriptMode; noteLanguage?: string; inputLanguageOverride?: InputLanguageOverride },
  ): Promise<CommandResult<EngineSnapshot>> {
    const validated = this.validateSessionOptions(patch ?? {});
    if (!validated.ok) return failure<EngineSnapshot>('INTERNAL_ERROR', validated.message);
    return this.queue.enqueue(async () => {
      const existing = await getSession(sessionId).catch(() => null);
      if (!existing) return failure<EngineSnapshot>('NOT_FOUND', 'That session no longer exists.');
      const updated = await updateSessionOptions(sessionId, validated.patch);
      if (!updated) return failure<EngineSnapshot>('NOT_FOUND', 'That session no longer exists.');
      this.addLog(
        'storage',
        'info',
        'Session options updated',
        `${updated.transcriptMode} · notes ${updated.noteLanguage} · input ${updated.inputLanguageOverride}`,
      );
      this.notifyLibraryChanged();
      this.touch();
      this.broadcastState(true);
      this.queuePersist();
      return { ok: true as const, data: this.getSnapshot() };
    });
  }

  /**
   * Regenerates a note for any session (active or archived). Options supplied
   * with the command are persisted first, then a fresh generation snapshot is
   * taken from the chunks currently stored for that session. For the active
   * session this behaves like Generate Now (buffered audio is flushed first).
   */
  private async handleRegenerateNote(
    sessionId: string,
    options: { noteLanguage?: string; transcriptMode?: TranscriptMode },
  ): Promise<CommandResult<EngineSnapshot>> {
    const validated = this.validateSessionOptions(options ?? {});
    if (!validated.ok) return failure<EngineSnapshot>('INTERNAL_ERROR', validated.message);
    return this.queue.enqueue(async () => {
      const r = this.runtime;
      if (this.hasInFlightGeneration(sessionId)) {
        return failure<EngineSnapshot>('BUSY', 'A note is already being generated for this session.');
      }
      const existing = await getSession(sessionId).catch(() => null);
      if (!existing) return failure<EngineSnapshot>('NOT_FOUND', 'That session no longer exists.');
      if (Object.keys(validated.patch).length > 0) {
        const updated = await updateSessionOptions(sessionId, validated.patch);
        if (!updated) return failure<EngineSnapshot>('NOT_FOUND', 'That session no longer exists.');
      }

      const isActive = r.sessionId === sessionId;
      if (isActive && r.captureAttached && r.activeTabId !== null) {
        // Active capture: same path as Generate Now (flush pending audio, draft all chunks).
        this.disarmPauseTimer();
        r.pauseDeadline = null;
        if (!r.isAd) {
          this.freezeClockForFlush(r);
          await this.pushClockSync();
          await this.stopRecorderForFlush();
        }
        const result = await this.triggerFlush('manual', { force: true });
        if (!result.ok) {
          this.touch();
          this.broadcastState(true);
          this.queuePersist();
          return failure<EngineSnapshot>(result.code, result.message);
        }
        this.addLog('background', 'info', 'Note regeneration started', `${sessionId} · active session`);
      } else {
        const started = await this.beginGenerationForSession(sessionId, 'manual', isActive ? r : null);
        if (!started.started) {
          this.touch();
          this.broadcastState(true);
          this.queuePersist();
          return failure<EngineSnapshot>(
            started.code ?? 'NO_AUDIO_BUFFERED',
            started.message ?? 'No audio has been buffered yet.',
          );
        }
        this.addLog(
          'background',
          'info',
          'Note regeneration started',
          `${sessionId} · ${isActive ? 'active session' : 'library session'}`,
        );
      }
      this.touch();
      this.broadcastState(true);
      this.queuePersist();
      return { ok: true as const, data: this.getSnapshot() };
    });
  }

  private async handleCaptureFrameNow(tabId: number): Promise<CommandResult<EngineSnapshot>> {
    return this.queue.enqueue(async () => {
      const r = this.runtime;
      if (r.activeTabId !== tabId || !r.sessionId) {
        return failure<EngineSnapshot>('NO_SESSION', 'Start listening on this tab before capturing a frame.');
      }
      if (!r.captureAttached) {
        return failure<EngineSnapshot>('NOT_ACTIVE_TAB', 'Capture is not attached to this tab.');
      }
      if (r.isAd || r.state === 'AD_PAUSED') {
        return failure<EngineSnapshot>('CAPTURE_FAILED', 'Frames cannot be captured while an ad is playing.');
      }
      const frame = await this.requestFrameFromContent(tabId, 'manual');
      if (!frame) {
        return failure<EngineSnapshot>(
          'CAPTURE_FAILED',
          'Frame capture failed. Make sure the video is visible and has a decoded frame, then try again.',
        );
      }
      try {
        const saved = await addFrame({
          sessionId: r.sessionId,
          timestamp: normalizeNonNegative(frame.videoTime, r.currentTime),
          dataUrl: frame.dataUrl,
          mimeType: frame.mimeType,
          width: frame.width,
          height: frame.height,
          sizeBytes: frame.sizeBytes,
          triggerReason: 'manual',
        });
        r.lastAutoFrameAtWall = Date.now();
        r.lastAutoFrameVideoTime = saved.timestamp;
        this.addLog('content', 'info', 'Frame captured', `${formatTimestamp(saved.timestamp)} · ${saved.width}×${saved.height} · ${Math.round(saved.sizeBytes / 1024)} KB`);
        this.notifyLibraryChanged();
        this.touch();
        this.broadcastState(true);
        this.queuePersist();
        return { ok: true, data: this.getSnapshot() };
      } catch (error) {
        const message = `Could not save captured frame: ${errorMessage(error)}`;
        this.addLog('storage', 'error', message);
        return failure<EngineSnapshot>('CAPTURE_FAILED', message);
      }
    });
  }

  private async handleGetLibrary(): Promise<CommandResult<LibraryData>> {
    try {
      return { ok: true, data: filterLibraryForDisplay(await getLibraryData(), this.visibilityThresholdSeconds) };
    } catch (error) {
      return failure('INTERNAL_ERROR', `Could not read library: ${errorMessage(error)}`);
    }
  }

  private async handleGetSessionDetail(sessionId: string): Promise<CommandResult<SessionDetail>> {
    try {
      const detail = await getSessionDetail(sessionId);
      if (!detail) return failure('NOT_FOUND', 'That session no longer exists.');
      return { ok: true, data: detail };
    } catch (error) {
      return failure('INTERNAL_ERROR', `Could not read session: ${errorMessage(error)}`);
    }
  }

  private async handleExportVideo(sessionId: string, format: ExportFormat): Promise<CommandResult<ExportPayload>> {
    try {
      return { ok: true, data: await exportVideo(sessionId, format) };
    } catch (error) {
      const message = errorMessage(error);
      if (/not found/i.test(message)) return failure('NOT_FOUND', 'That session no longer exists.');
      return failure('INTERNAL_ERROR', `Export failed: ${message}`);
    }
  }

  private async handleExportPlaylist(playlistId: string, format: ExportFormat): Promise<CommandResult<ExportPayload>> {
    try {
      return { ok: true, data: await exportPlaylist(playlistId, format) };
    } catch (error) {
      const message = errorMessage(error);
      if (/not found/i.test(message)) return failure('NOT_FOUND', 'That playlist no longer exists.');
      return failure('INTERNAL_ERROR', `Export failed: ${message}`);
    }
  }

  /* --------------------------- Clear storage ----------------------------- */

  private async handleClearStorage(): Promise<CommandResult<EngineSnapshot>> {
    return this.queue.enqueue(async () => {
      const r = this.runtime;
      const tabId = r.activeTabId;
      const wasAttached = r.captureAttached;
      this.runtime.epoch += 1;
      const epoch = this.runtime.epoch;
      this.disarmPauseTimer();
      this.pendingAutoFlushReason = null;

      if (tabId !== null && wasAttached) void this.sendContentObserving(tabId, false);
      try {
        if (await hasOffscreenDocument()) {
          await requestOffscreen({ target: 'offscreen', command: 'STOP_CAPTURE' });
        }
      } catch (error) {
        this.addLog('offscreen', 'warn', 'Offscreen capture cleanup failed during clear', errorMessage(error));
      }
      await closeOffscreenDocument();

      try {
        await clearAllData();
      } catch (error) {
        const message = `Could not clear local storage: ${errorMessage(error)}`;
        this.addLog('storage', 'error', message);
        return failure('INTERNAL_ERROR', message);
      }

      const oldLog = this.debugLog;
      this.runtime = createFreshRuntime(epoch);
      this.runtime.updatedAt = Date.now();
      this.runtime.pauseThresholdSeconds = this.pauseThresholdViewValue();
      this.debugLog = oldLog.slice(-40);
      this.addLog('storage', 'info', 'All local data cleared', 'Playlists, sessions, chunks, frames, notes and pending drafts were removed');
      this.notifyLibraryChanged();
      this.broadcastState(true);
      this.queuePersist();
      return { ok: true, data: this.getSnapshot() };
    });
  }

  /* -------------------------- Tab / URL events --------------------------- */

  async handleTabRemoved(tabId: number): Promise<void> {
    await this.init();
    await this.queue.enqueue(async () => {
      const r = this.runtime;
      if (r.activeTabId !== tabId) return;
      if (r.captureAttached) {
        this.addLog('content', 'event', 'TAB_CLOSED', `Tab ${tabId} closed while listening`);
        const sessionId = r.sessionId;
        // Stop the capture and commit any final chunks before resetting runtime.
        this.disarmPauseTimer();
        r.pauseDeadline = null;
        if (sessionId) {
          this.freezeClockForFlush(r);
          await this.pushClockSync();
        }
        r.captureAttached = false;
        r.isPlaying = false;
        r.isAd = false;
        r.preAdState = null;
        try {
          await requestOffscreen({ target: 'offscreen', command: 'STOP_CAPTURE' });
        } catch (error) {
          // The offscreen document often disappears with its captured tab.
          this.addLog('offscreen', 'info', 'Offscreen capture was already gone', errorMessage(error));
        }
        await closeOffscreenDocument();
        if (sessionId) {
          await this.refreshRuntimeStats(sessionId);
          await markSessionPaused(sessionId).catch(() => undefined);
        }
        const dirty = r.dirtyChunks;
        const noteCount = r.noteCount;
        const chunkCount = r.chunkCount;
        const latestNote = sessionId ? await getLatestNote(sessionId).catch(() => null) : null;
        const belowVisibilityThreshold = this.isBelowVisibilityThreshold(r.bufferedSeconds);
        const needsGeneration =
          sessionId !== null &&
          !belowVisibilityThreshold &&
          chunkCount > 0 &&
          (dirty || noteCount === 0 || (latestNote !== null && chunkCount > latestNote.chunkCount));
        const inFlight = sessionId !== null && this.hasInFlightGeneration(sessionId);
        if (sessionId && belowVisibilityThreshold && !inFlight) {
          this.addLog(
            'background',
            'info',
            `Tab closed below ${this.visibilityThresholdSeconds}s visibility threshold — kept hidden without drafting`,
            `${formatTimestamp(r.bufferedSeconds)} buffered · ${chunkCount} chunk${chunkCount === 1 ? '' : 's'}`,
          );
        } else if (sessionId && !inFlight && needsGeneration) {
          const started = await this.beginGenerationForSession(sessionId, 'unload', null);
          if (started.started) {
            this.addLog('background', 'info', 'Drafting final note from chunks saved before the tab closed');
          }
        } else if (sessionId && inFlight) {
          this.addLog('background', 'info', 'A draft for the closed tab was already generating');
        }
        // Reset ownership so another tab starts clean; old generation finalizes
        // independently and notifies the library when its note is saved.
        this.resetToIdle(null);
        return;
      }
      if (r.activeTabId === tabId) {
        this.resetToIdle(null);
      }
    });
  }

  async handleTabUrlChanged(tabId: number, url: string): Promise<void> {
    await this.init();
    if (this.runtime.activeTabId !== tabId || !this.runtime.captureAttached) return;
    if (isYouTubeVideoUrl(url)) return; // content script reports video switches on video pages
    await this.queue.enqueue(async () => {
      const r = this.runtime;
      if (r.activeTabId !== tabId || !r.captureAttached) return;
      this.addLog('content', 'event', 'LEFT_VIDEO_PAGE', 'Tab navigated away from a video URL');
      await this.detachCaptureAndFlush(tabId, 'unload');
      this.broadcastState(true);
      this.queuePersist();
    });
  }

  /* ----------------------- Multi-tab playback focus ---------------------- */

  private async collectPlaybackTabs(): Promise<PlaybackTabInfo[]> {
    try {
      const tabs = await chrome.tabs.query({ url: YOUTUBE_URL_PATTERNS });
      const result: PlaybackTabInfo[] = [];
      for (const tab of tabs) {
        if (typeof tab.id !== 'number') continue;
        result.push({
          tabId: tab.id,
          windowId: tab.windowId,
          active: tab.active === true,
          audible: tab.audible === true,
          url: tab.url,
          title: tab.title,
          lastActivatedAt: this.lastTabActivatedAt.get(tab.id),
        });
      }
      return result;
    } catch (error) {
      this.addLog('background', 'warn', 'Could not list YouTube tabs for playback arbitration', errorMessage(error));
      return [];
    }
  }

  /**
   * A tab became the active tab in its window. Remember when, and — only if
   * capture is already attached and the newly active tab is a YouTube video
   * that is audible — try to follow playback to it. Activating a silent or
   * non-YouTube tab leaves the current capture running (tabCapture keeps
   * capturing background tabs).
   */
  async handleTabActivated(tabId: number): Promise<void> {
    await this.init();
    this.lastTabActivatedAt.set(tabId, Date.now());
    const r = this.runtime;
    if (!r.captureAttached || r.activeTabId === null || r.activeTabId === tabId) return;

    const playbackTabs = await this.collectPlaybackTabs();
    const target = choosePlaybackTab(playbackTabs, {
      preferredTabId: tabId,
      capturedTabId: r.activeTabId,
      requirePlaying: true,
    });
    // Only follow the tab that was just activated; never steal capture because
    // some other (background) tab happens to be audible.
    if (!target || target.tabId !== tabId) return;
    await this.attemptAutoFollowToTab(tabId);
  }

  /**
   * The audible flag of a tab changed. Only a tab that became audible while
   * active is auto-followed; a captured tab turning inaudible is left attached
   * (audio may resume; content events handle pause/end).
   */
  async handleTabAudibleChanged(tabId: number, audible: boolean, active?: boolean): Promise<void> {
    await this.init();
    const r = this.runtime;
    if (!r.captureAttached || r.activeTabId === null || r.activeTabId === tabId) return;
    if (!audible) return;
    let isActive = active === true;
    if (active === undefined) {
      try {
        const tab = await chrome.tabs.get(tabId);
        isActive = tab.active === true;
      } catch {
        return;
      }
    }
    if (!isActive) return;
    await this.attemptAutoFollowToTab(tabId);
  }

  private async attemptAutoFollowToTab(tabId: number): Promise<void> {
    await this.init();
    if (this.autoFollowInProgress) return;
    this.autoFollowInProgress = true;
    try {
      const r = this.runtime;
      if (!r.captureAttached || r.activeTabId === null || r.activeTabId === tabId) return;

      let tab: chrome.tabs.Tab;
      try {
        tab = await chrome.tabs.get(tabId);
      } catch {
        return;
      }
      if (!tab.url || !isYouTubeVideoUrl(tab.url)) return;
      if (tab.audible !== true) return;

      await this.queue.enqueue(async () => {
        const current = this.runtime;
        if (!current.captureAttached || current.activeTabId === null || current.activeTabId === tabId) return;

        // Acquire the new stream id before touching the current capture: if
        // Chrome refuses (gesture requirement), the existing capture stays intact.
        let streamId: string;
        try {
          streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
        } catch (error) {
          this.addLog(
            'background',
            'warn',
            'Active YouTube tab is playing; click the extension icon there to switch capture (Chrome requires a gesture).',
            errorMessage(error),
          );
          return;
        }
        if (!streamId) {
          this.addLog(
            'background',
            'warn',
            'Active YouTube tab is playing; click the extension icon there to switch capture (Chrome requires a gesture).',
            'Chrome did not return a tab capture stream id.',
          );
          return;
        }

        const snapshot = await this.getContentState(tabId);
        if (!snapshot || !snapshot.video || !snapshot.video.videoId) {
          this.addLog(
            'background',
            'warn',
            'Auto-switch skipped: no active video on the newly playing tab',
            'Keeping the current capture running.',
          );
          return;
        }
        if (!this.runtime.captureAttached || this.runtime.activeTabId === null || this.runtime.activeTabId === tabId) {
          return;
        }

        const loaded: LoadedSnapshot = {
          video: snapshot.video,
          currentTime: normalizeNonNegative(snapshot.currentTime),
          duration: normalizeNonNegative(snapshot.duration, 0) || snapshot.video.duration,
          isPlaying: snapshot.isPlaying === true,
          isAd: snapshot.isAd === true,
          playbackRate: normalizeRate(snapshot.playbackRate),
        };
        const result = await this.startListeningWithStream(tabId, streamId, loaded);
        if (result.ok) {
          this.addLog(
            'background',
            'info',
            'Auto-switched capture to active playing tab',
            `${snapshot.video.title} · tab ${tabId}`,
          );
        }
      });
    } catch (error) {
      this.addLog('background', 'warn', 'Multi-tab auto-switch failed', errorMessage(error));
    } finally {
      this.autoFollowInProgress = false;
    }
  }

  /* ------------------------- Message type entry -------------------------- */

  async handleRuntimeMessage(message: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> {
    if (isBackgroundCommand(message)) {
      return this.handleCommand(message);
    }
    if (isYouTubeEventMessage(message)) {
      const tabId = sender.tab?.id;
      if (typeof tabId !== 'number') return undefined;
      const event = (message as YouTubeEventMessage).event;
      await this.handleContentEventFromTab(tabId, event);
      return undefined;
    }
    if (isOffscreenEventMessage(message)) {
      const event = (message as OffscreenEventMessage).event;
      await this.handleOffscreenEvent(event);
      return undefined;
    }
    return undefined;
  }
}
