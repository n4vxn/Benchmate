import { STORAGE_SESSION_RUNTIME_KEY } from '../shared/constants';
import type { PauseThresholdSetting } from '../shared/settings';
import type { DebugLogEntry, EngineState, RecorderClock, VideoMetadata } from '../shared/types';

/**
 * Internal, JSON-serializable runtime. Persisted to chrome.storage.session so a
 * sleeping/waking MV3 service worker can resume ownership of an in-flight
 * capture (the offscreen document keeps recording while the worker sleeps).
 */
export interface InternalRuntime {
  activeTabId: number | null;
  state: EngineState;
  captureAttached: boolean;
  sessionId: string | null;
  video: VideoMetadata | null;
  playlistTitle: string | null;
  currentTime: number;
  duration: number;
  playbackRate: number;
  isPlaying: boolean;
  isAd: boolean;
  preAdState: EngineState | null;
  pauseDeadline: number | null;
  chunkCount: number;
  /** Chunk count covered by the latest saved note for this session. */
  notedChunkCount: number;
  bufferedSeconds: number;
  dirtyChunks: boolean;
  /** Video time of the latest ambient (periodic/scene-change) frame, or current time when none yet. */
  lastAutoFrameVideoTime: number;
  /** Wall-clock milliseconds of the latest automatic frame attempt (throttles scene-change bursts). */
  lastAutoFrameAtWall: number;
  /** Number of automatic frames saved for the current session (manual frames are not counted). */
  autoFrameCount: number;
  noteCount: number;
  latestNoteVersion: number | null;
  currentNoteId: string | null;
  lastError: string | null;
  startedAt: number | null;
  updatedAt: number;
  /** Short preview of the latest transcribed speech (rolling live transcription). */
  latestTranscript: string;
  /** Spoken language detected from transcription, or null when unknown/not yet detected. */
  detectedLanguage: string | null;
  /** Auto-draft pause threshold in effect for this runtime (30s, 60s, or manual). */
  pauseThresholdSeconds: PauseThresholdSetting;
  clock: RecorderClock;
  /** Incremented on Clear Storage so stale async generations are discarded. */
  epoch: number;
}

export interface PersistedRuntimeState {
  version: 1;
  runtime: InternalRuntime;
  debugLog: DebugLogEntry[];
  savedAt: number;
}

export function createClock(overrides: Partial<RecorderClock> = {}): RecorderClock {
  return {
    videoTime: 0,
    duration: 0,
    isPlaying: false,
    playbackRate: 1,
    syncedAtWall: Date.now(),
    ...overrides,
  };
}

export function createFreshRuntime(epoch = 0): InternalRuntime {
  const now = Date.now();
  return {
    activeTabId: null,
    state: 'IDLE',
    captureAttached: false,
    sessionId: null,
    video: null,
    playlistTitle: null,
    currentTime: 0,
    duration: 0,
    playbackRate: 1,
    isPlaying: false,
    isAd: false,
    preAdState: null,
    pauseDeadline: null,
    chunkCount: 0,
    notedChunkCount: 0,
    bufferedSeconds: 0,
    dirtyChunks: false,
    lastAutoFrameVideoTime: 0,
    lastAutoFrameAtWall: 0,
    autoFrameCount: 0,
    noteCount: 0,
    latestNoteVersion: null,
    currentNoteId: null,
    lastError: null,
    startedAt: null,
    updatedAt: now,
    latestTranscript: '',
    detectedLanguage: null,
    pauseThresholdSeconds: 30,
    clock: createClock(),
    epoch,
  };
}

function sanitizePauseThreshold(value: unknown): PauseThresholdSetting {
  return value === 30 || value === 60 || value === 'manual' ? value : 30;
}

const ENGINE_STATES: ReadonlySet<string> = new Set([
  'IDLE',
  'ARMED',
  'LISTENING',
  'PAUSED_BUFFERING',
  'AD_PAUSED',
  'GENERATING',
  'SAVED',
]);

/** Defensive validation for data read back from session storage. */
export function sanitizePersistedRuntime(input: unknown): PersistedRuntimeState | null {
  if (!input || typeof input !== 'object') return null;
  const candidate = input as Partial<PersistedRuntimeState>;
  if (candidate.version !== 1) return null;
  const raw = candidate.runtime;
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<InternalRuntime>;
  if (typeof r.state !== 'string' || !ENGINE_STATES.has(r.state)) return null;

  const fresh = createFreshRuntime(typeof r.epoch === 'number' ? r.epoch : 0);
  const runtime: InternalRuntime = {
    ...fresh,
    ...r,
    state: r.state as EngineState,
    clock: { ...fresh.clock, ...(r.clock ?? {}) },
    activeTabId: typeof r.activeTabId === 'number' ? r.activeTabId : null,
    captureAttached: r.captureAttached === true,
    sessionId: typeof r.sessionId === 'string' ? r.sessionId : null,
    video: r.video && typeof r.video === 'object' ? r.video : null,
    playlistTitle: typeof r.playlistTitle === 'string' ? r.playlistTitle : null,
    preAdState: typeof r.preAdState === 'string' && ENGINE_STATES.has(r.preAdState) ? r.preAdState : null,
    latestTranscript: typeof r.latestTranscript === 'string' ? r.latestTranscript : '',
    detectedLanguage:
      typeof r.detectedLanguage === 'string' && r.detectedLanguage.trim().length > 0 ? r.detectedLanguage : null,
    pauseThresholdSeconds: sanitizePauseThreshold(r.pauseThresholdSeconds),
  };
  const debugLog = Array.isArray(candidate.debugLog)
    ? candidate.debugLog.filter(
        (entry): entry is DebugLogEntry =>
          Boolean(entry) && typeof entry === 'object' && typeof (entry as DebugLogEntry).message === 'string',
      )
    : [];
  return {
    version: 1,
    runtime,
    debugLog,
    savedAt: typeof candidate.savedAt === 'number' ? candidate.savedAt : Date.now(),
  };
}

export async function loadPersistedRuntime(): Promise<PersistedRuntimeState | null> {
  try {
    const stored = await chrome.storage.session.get(STORAGE_SESSION_RUNTIME_KEY);
    return sanitizePersistedRuntime(stored[STORAGE_SESSION_RUNTIME_KEY]);
  } catch (error) {
    console.warn('[Ambient Notes] Could not read session runtime state', error);
    return null;
  }
}

export async function savePersistedRuntime(state: PersistedRuntimeState): Promise<void> {
  try {
    await chrome.storage.session.set({ [STORAGE_SESSION_RUNTIME_KEY]: state });
  } catch (error) {
    console.warn('[Ambient Notes] Could not persist runtime state', error);
  }
}

export async function clearPersistedRuntime(): Promise<void> {
  try {
    await chrome.storage.session.remove(STORAGE_SESSION_RUNTIME_KEY);
  } catch {
    // ignore
  }
}
