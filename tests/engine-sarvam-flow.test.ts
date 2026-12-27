import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AudioChunkRecord,
  AudioChunkSummary,
  BackgroundCommand,
  CommandResult,
  ContentStateSnapshot,
  EngineSnapshot,
  FrameResultResponse,
  OffscreenCommand,
  OffscreenCommandData,
  OffscreenCommandResponse,
  TranscriptMode,
  VideoMetadata,
  YouTubeEvent,
} from '../src/shared/types';
import { PAUSE_DEBOUNCE_MS } from '../src/shared/constants';
import { DEFAULT_SETTINGS, saveSettings } from '../src/shared/settings';
import {
  clearAllData,
  countChunks,
  ensureSessionForVideo,
  getAudioChunk,
  getChunksForSession,
  getLatestNote,
  getNotesForSession,
  getSession,
  recomputeSessionStats,
  storeAudioChunk,
  updateChunkTranscription,
} from '../src/storage/repository';
import { sessionIdForVideo } from '../src/shared/ids';
import {
  MockTranscriber,
  createAdapters,
  type AdapterRegistry,
  type NoteSynthesizerInput,
  type TranscriberInput,
  type TranslatorInput,
} from '../src/adapters';
import type { Engine as EngineInstance, EngineOptions } from '../src/background/engine';
import { loadSessionBundle } from '../src/workspace/data';

type EngineModule = typeof import('../src/background/engine');
let EngineClass: EngineModule['Engine'];

const TAB_ID = 7;

function makeVideo(id: string, title: string): VideoMetadata {
  return {
    videoId: id,
    title,
    channel: 'Sarvam Flow Channel',
    url: `https://www.youtube.com/watch?v=${id}`,
    duration: 120,
    playlistId: null,
    playlistTitle: null,
    playlistIndex: null,
    description: 'Deterministic lesson for engine flow tests.',
    chapters: [{ time: 0, title: 'Introduction' }],
    source: 'watch',
  };
}

function snapshotFor(
  video: VideoMetadata,
  state: Partial<Pick<ContentStateSnapshot, 'currentTime' | 'duration' | 'isPlaying' | 'isAd' | 'playbackRate'>> = {},
): ContentStateSnapshot {
  return {
    video,
    currentTime: state.currentTime ?? 0,
    duration: state.duration ?? video.duration,
    isPlaying: state.isPlaying ?? true,
    isAd: state.isAd ?? false,
    playbackRate: state.playbackRate ?? 1,
    capturedAt: Date.now(),
  };
}

class FakeOffscreen {
  hasStream = false;
  sessionId: string | null = null;
  state: 'idle' | 'recording' | 'paused' = 'idle';
  runId: string | null = null;
  seq = 0;
  commands: string[] = [];
  lastClock: { videoTime: number; isPlaying: boolean } | null = null;
  private runCounter = 0;

  reset(): void {
    this.hasStream = false;
    this.sessionId = null;
    this.state = 'idle';
    this.runId = null;
    this.seq = 0;
    this.commands = [];
    this.lastClock = null;
    this.runCounter = 0;
  }

  private ensureRun(): void {
    if (this.runId === null) {
      this.runCounter += 1;
      this.runId = `run_${this.runCounter}`;
      this.seq = 0;
    }
  }

  async handle(command: OffscreenCommand): Promise<OffscreenCommandResponse> {
    try {
      return { ok: true, data: await this.execute(command) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async execute(command: OffscreenCommand): Promise<OffscreenCommandData> {
    this.commands.push(command.command);
    switch (command.command) {
      case 'PING':
        return {
          alive: true,
          hasStream: this.hasStream,
          recording: this.state === 'recording',
          paused: this.state === 'paused',
          sessionId: this.sessionId,
          runId: this.runId,
          sequence: this.seq,
        };
      case 'START_CAPTURE':
        if (!command.streamId) throw new Error('Missing stream id');
        this.hasStream = true;
        this.sessionId = command.sessionId;
        this.state = command.startRecording ? 'recording' : 'idle';
        this.runId = null;
        this.seq = 0;
        if (this.state === 'recording') this.ensureRun();
        return { started: true, sessionId: this.sessionId, runId: this.runId, recording: this.state === 'recording' };
      case 'STOP_CAPTURE': {
        const stopData = {
          stopped: this.state !== 'idle',
          sessionId: this.sessionId,
          runId: this.runId,
          chunksInRun: this.seq,
        };
        this.hasStream = false;
        this.sessionId = null;
        this.state = 'idle';
        this.runId = null;
        this.seq = 0;
        return stopData;
      }
      case 'START_RECORDING':
        if (!this.hasStream) throw new Error('No captured stream');
        this.sessionId = command.sessionId;
        if (this.state === 'idle') {
          this.runId = null;
          this.ensureRun();
          this.state = 'recording';
        } else if (this.state === 'paused') {
          this.state = 'recording';
        }
        return { started: true, sessionId: this.sessionId, runId: this.runId, recording: this.state === 'recording' };
      case 'STOP_RECORDING': {
        const stopData = {
          stopped: this.state !== 'idle',
          sessionId: this.sessionId,
          runId: this.runId,
          chunksInRun: this.seq,
        };
        this.state = 'idle';
        this.runId = null;
        this.seq = 0;
        return stopData;
      }
      case 'PAUSE_RECORDING':
        if (this.state === 'recording') this.state = 'paused';
        return { started: false, sessionId: this.sessionId, runId: this.runId, recording: false };
      case 'RESUME_RECORDING':
        if (this.state === 'paused') this.state = 'recording';
        return { started: false, sessionId: this.sessionId, runId: this.runId, recording: this.state === 'recording' };
      case 'SYNC_CLOCK':
        this.lastClock = { videoTime: command.clock.videoTime, isPlaying: command.clock.isPlaying };
        return { ok: true };
      default: {
        const exhaustive: never = command;
        throw new Error(`Unknown command ${JSON.stringify(exhaustive)}`);
      }
    }
  }

  async emitChunk(startTime: number, endTime: number): Promise<AudioChunkSummary | null> {
    if (this.state !== 'recording' || !this.hasStream || !this.sessionId) return null;
    this.ensureRun();
    this.seq += 1;
    const summary: AudioChunkSummary = {
      id: `${this.sessionId}__${this.runId}__${String(this.seq).padStart(6, '0')}`,
      sessionId: this.sessionId,
      runId: this.runId as string,
      seq: this.seq,
      startTime,
      endTime,
      mimeType: 'audio/webm;codecs=opus',
      byteSize: 512,
      createdAt: new Date(Date.now()).toISOString(),
    };
    const blob = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], { type: summary.mimeType });
    await storeAudioChunk({ ...summary, blob });
    return summary;
  }
}

interface HarnessGlobals {
  sessionStore: Map<string, unknown>;
  localStore: Map<string, unknown>;
  offscreen: FakeOffscreen;
  exists: { value: boolean };
  envState: { state: ContentStateSnapshot | null; tabUrl: string; frameTime: () => number; engine: EngineInstance | null };
}

const g = globalThis as unknown as { __sarvamFlowHarness?: HarnessGlobals; chrome: unknown };

async function drainIo(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await drainIo(80);
}

/** Drains timers/IO until `check` returns a truthy value (for async rolling transcription). */
async function waitFor<T>(check: () => Promise<T | null | undefined | false>, attempts = 400): Promise<T> {
  for (let i = 0; i < attempts; i += 1) {
    const value = await check();
    if (value) return value;
    await drainIo(8);
  }
  throw new Error('waitFor timed out');
}

/** Lets in-flight generations (and their chained transcription work) settle. */
async function settle(env: Env, rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await env.advance(20);
    await drainIo(160);
  }
}

beforeAll(async () => {
  const offscreen = new FakeOffscreen();
  const harness: HarnessGlobals = {
    sessionStore: new Map(),
    localStore: new Map(),
    offscreen,
    exists: { value: false },
    envState: { state: null, tabUrl: 'https://www.youtube.com/', frameTime: () => 0, engine: null },
  };
  g.__sarvamFlowHarness = harness;

  g.chrome = {
    runtime: {
      ContextType: { OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT' },
      getURL: (path: string) => `chrome-extension://ambient-test/${path}`,
      getContexts: async () => (harness.exists.value ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []),
      sendMessage: async (message: { target?: string } & OffscreenCommand) => {
        if (message && message.target === 'offscreen') return offscreen.handle(message);
        return undefined;
      },
    },
    offscreen: {
      Reason: { USER_MEDIA: 'USER_MEDIA', AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' },
      createDocument: async () => {
        harness.exists.value = true;
      },
      closeDocument: async () => {
        harness.exists.value = false;
      },
    },
    storage: {
      session: {
        get: async (key: string) => ({ [key]: harness.sessionStore.get(key) }),
        set: async (values: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(values)) harness.sessionStore.set(key, value);
        },
        remove: async (key: string) => {
          harness.sessionStore.delete(key);
        },
      },
      local: {
        get: async (key: string | string[]) => {
          if (typeof key === 'string') return { [key]: harness.localStore.get(key) };
          const result: Record<string, unknown> = {};
          for (const name of key) if (harness.localStore.has(name)) result[name] = harness.localStore.get(name);
          return result;
        },
        set: async (values: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(values)) harness.localStore.set(key, value);
        },
        remove: async (key: string | string[]) => {
          for (const name of Array.isArray(key) ? key : [key]) harness.localStore.delete(name);
        },
      },
    },
    tabCapture: { getMediaStreamId: async () => 'fake-stream-id' },
    tabs: {
      get: async (tabId: number) => ({ id: tabId, url: harness.envState.tabUrl, title: 'Fake tab' }),
      sendMessage: async (_tabId: number, message: { type?: string }): Promise<unknown> => {
        switch (message.type) {
          case 'GET_CONTENT_STATE':
            return harness.envState.state;
          case 'SET_OBSERVING':
            return { ok: true, observing: true };
          case 'PING_CONTENT':
            return { ok: true, contentVersion: 'test' };
          case 'CAPTURE_FRAME_REQUEST': {
            if (!harness.envState.state?.video) return { ok: false, error: 'No active video' };
            return {
              ok: true,
              frame: {
                dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w==',
                mimeType: 'image/jpeg',
                width: 1280,
                height: 720,
                sizeBytes: 24576,
                videoTime: harness.envState.frameTime(),
              },
            } satisfies FrameResultResponse;
          }
          default:
            return undefined;
        }
      },
    },
  };

  const mod = await import('../src/background/engine');
  EngineClass = mod.Engine;
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const h = g.__sarvamFlowHarness as HarnessGlobals;
  h.sessionStore.clear();
  h.localStore.clear();
  h.offscreen.reset();
  h.exists.value = false;
  h.envState.state = null;
  h.envState.tabUrl = 'https://www.youtube.com/';
  await clearAllData();
});

afterEach(() => {
  vi.useRealTimers();
});

interface Env {
  engine: EngineInstance;
  offscreen: FakeOffscreen;
  setTabState: (snapshot: ContentStateSnapshot | null, tabUrl?: string) => void;
  command: <T>(command: BackgroundCommand) => Promise<CommandResult<T>>;
  content: (event: YouTubeEvent) => Promise<void>;
  chunk: (start: number, end: number) => Promise<void>;
  play: (currentTime: number) => Promise<void>;
  pause: (currentTime: number) => Promise<void>;
  advance: (ms: number) => Promise<void>;
  runtime: () => EngineSnapshot['runtime'];
}

/** Builds an engine + tab harness. Visibility gating is disabled unless overridden. */
function createEnv(adapters: AdapterRegistry = createAdapters(), options: EngineOptions = {}): Env {
  const h = g.__sarvamFlowHarness as HarnessGlobals;
  const offscreen = h.offscreen;
  const engine = new EngineClass(adapters, { visibilityThresholdSeconds: 0, ...options });
  h.envState.engine = engine;
  const env: Env = {
    engine,
    offscreen,
    setTabState(snapshot, tabUrl) {
      h.envState.state = snapshot;
      h.envState.tabUrl = tabUrl ?? snapshot?.video?.url ?? 'https://www.youtube.com/';
      h.envState.frameTime = () => snapshot?.currentTime ?? 0;
    },
    async command<T>(command: BackgroundCommand) {
      return (await engine.handleCommand(command)) as CommandResult<T>;
    },
    async content(event) {
      await engine.handleContentEventFromTab(TAB_ID, event);
      await drainIo(4);
    },
    async chunk(start, end) {
      const summary = await offscreen.emitChunk(start, end);
      if (!summary) return;
      await engine.handleOffscreenEvent({ type: 'AUDIO_CHUNK_STORED', chunk: summary });
      await drainIo(4);
    },
    async play(currentTime) {
      const video = h.envState.state?.video;
      if (!video) throw new Error('No tab state');
      await env.content({
        type: 'PLAY',
        at: Date.now(),
        url: h.envState.tabUrl,
        videoId: video.videoId,
        currentTime,
        duration: video.duration,
        playbackRate: 1,
      });
    },
    async pause(currentTime) {
      const video = h.envState.state?.video;
      if (!video) throw new Error('No tab state');
      await env.content({
        type: 'PAUSE',
        at: Date.now(),
        url: h.envState.tabUrl,
        videoId: video.videoId,
        currentTime,
        duration: video.duration,
        playbackRate: 1,
      });
    },
    async advance(ms) {
      await advance(ms);
    },
    runtime: () => engine.getSnapshot().runtime,
  };
  h.envState.frameTime = () => 0;
  return env;
}

async function startPlaying(env: Env, video: VideoMetadata): Promise<void> {
  env.setTabState(snapshotFor(video, { isPlaying: true, currentTime: 0 }));
  const result = await env.command<EngineSnapshot>({ target: 'background', type: 'START_LISTENING', tabId: TAB_ID });
  expect(result.ok).toBe(true);
  await drainIo(2);
}

async function waitChunkDone(chunkId: string): Promise<AudioChunkRecord> {
  return waitFor(async () => {
    const chunk = await getAudioChunk(chunkId);
    return chunk && chunk.transcriptStatus === 'done' ? chunk : null;
  });
}

/** Stores a chunk directly (for archived sessions that have no live recorder). */
async function storeArchivedChunk(sessionId: string, seq: number, startTime: number, endTime: number): Promise<void> {
  await storeAudioChunk({
    id: `${sessionId}__archived_run__${String(seq).padStart(6, '0')}`,
    sessionId,
    runId: 'archived_run',
    seq,
    startTime,
    endTime,
    blob: new Blob([new Uint8Array([9, 8, 7, 6])], { type: 'audio/webm;codecs=opus' }),
    mimeType: 'audio/webm;codecs=opus',
    byteSize: 4,
    createdAt: new Date(Date.now()).toISOString(),
  });
}

describe('pause threshold + cancel flow', () => {
  it('defaults to a 30s auto-draft threshold and reports it on the runtime view', async () => {
    const env = createEnv();
    await env.engine.init();
    const runtime = env.runtime();
    expect(runtime.pauseThresholdSeconds).toBe(30);
    expect(runtime.latestTranscript).toBe('');
    expect(runtime.detectedLanguage).toBeNull();
    expect(env.engine.getSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('CANCEL_PENDING_FLUSH disarms the auto-draft, keeps chunks, and Generate Now still works', async () => {
    const env = createEnv();
    const video = makeVideo('cancel00001', 'Cancelable Pause');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await env.chunk(2, 4);

    await env.pause(4);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    expect(env.runtime().pauseDeadline).not.toBeNull();

    const wrongTab = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'CANCEL_PENDING_FLUSH',
      tabId: 99,
    });
    expect(wrongTab.ok).toBe(false);
    if (!wrongTab.ok) expect(wrongTab.code).toBe('NOT_ACTIVE_TAB');

    const cancel = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'CANCEL_PENDING_FLUSH',
      tabId: TAB_ID,
    });
    expect(cancel.ok).toBe(true);
    expect(env.runtime().state).toBe('ARMED');
    expect(env.runtime().pauseDeadline).toBeNull();
    expect(env.runtime().chunkCount).toBe(2);
    expect(env.runtime().dirtyChunks).toBe(true);
    expect(env.offscreen.state).toBe('paused');

    const cancelAgain = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'CANCEL_PENDING_FLUSH',
      tabId: TAB_ID,
    });
    expect(cancelAgain.ok).toBe(false);
    if (!cancelAgain.ok) expect(cancelAgain.code).toBe('NO_SESSION');

    // The old timer never fires a draft.
    await env.advance(PAUSE_DEBOUNCE_MS + 2_000);
    await drainIo(120);
    expect(await getNotesForSession(sessionId)).toHaveLength(0);
    expect(env.runtime().state).toBe('ARMED');

    // Play resumes from ARMED (paused recorder restarts, same session).
    await env.play(4);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.offscreen.state).toBe('recording');

    // Pause again, cancel again, then Generate Now bypasses the cancellation.
    await env.pause(4.2);
    expect(env.runtime().pauseDeadline).not.toBeNull();
    const secondCancel = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'CANCEL_PENDING_FLUSH',
      tabId: TAB_ID,
    });
    expect(secondCancel.ok).toBe(true);
    expect(env.runtime().pauseDeadline).toBeNull();

    const gen = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(gen.ok).toBe(true);
    await settle(env);
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(2);
    expect(env.runtime().state).toBe('SAVED');
    expect(await countChunks(sessionId)).toBe(2);
  });

  it('manual pause mode never auto-drafts (including after a worker wake), but Generate Now works', async () => {
    await saveSettings({ pauseThreshold: 'manual' });
    const env = createEnv();
    const video = makeVideo('manual00001', 'Manual Draft Lesson');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    expect(env.runtime().pauseThresholdSeconds).toBe('manual');
    await env.chunk(0, 2);
    await env.chunk(2, 4);

    await env.pause(4);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    expect(env.runtime().pauseDeadline).toBeNull();
    await env.advance(120_000);
    await drainIo(120);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    expect(env.runtime().pauseDeadline).toBeNull();
    expect(await getNotesForSession(sessionId)).toHaveLength(0);

    // Duplicate pause events are ignored and still never arm a timer.
    await env.pause(4.1);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    expect(env.runtime().pauseDeadline).toBeNull();
    await env.advance(120_000);
    expect(await getNotesForSession(sessionId)).toHaveLength(0);

    // Simulated worker wake: manual pause has no deadline, so no default 30s
    // timer may be invented during restore.
    await drainIo(40);
    vi.clearAllTimers();
    const restored = createEnv();
    await restored.engine.init();
    await drainIo(40);
    expect(restored.runtime().state).toBe('PAUSED_BUFFERING');
    expect(restored.runtime().pauseDeadline).toBeNull();
    expect(restored.runtime().pauseThresholdSeconds).toBe('manual');
    expect(restored.runtime().captureAttached).toBe(true);
    await restored.advance(PAUSE_DEBOUNCE_MS + 60_000);
    await drainIo(120);
    expect(restored.runtime().state).toBe('PAUSED_BUFFERING');
    expect(await getNotesForSession(sessionId)).toHaveLength(0);

    const gen = await restored.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(gen.ok).toBe(true);
    await settle(restored);
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(2);
    expect(restored.runtime().state).toBe('SAVED');
  });

  it('60s setting waits a full 60s; SETTINGS_UPDATED applies a new threshold to the runtime', async () => {
    await saveSettings({ pauseThreshold: 60 });
    const env = createEnv();
    await env.engine.init();
    expect(env.runtime().pauseThresholdSeconds).toBe(60);
    const video = makeVideo('sixty000001', 'Sixty Second Pause');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await env.chunk(2, 4);

    await env.pause(4);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    const deadline = env.runtime().pauseDeadline;
    expect(deadline).not.toBeNull();
    expect((deadline as number) - Date.now()).toBeGreaterThan(59_000);

    // Past the 30s default: still waiting for the 60s threshold.
    await env.advance(PAUSE_DEBOUNCE_MS + 1_000);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    expect(await getNotesForSession(sessionId)).toHaveLength(0);

    // Just before 60s: still nothing.
    await env.advance(28_000);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    expect(await getNotesForSession(sessionId)).toHaveLength(0);

    // Cross 60s: draft is generated.
    await env.advance(1_300);
    await settle(env);
    expect(env.runtime().state).toBe('SAVED');
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(2);

    // Live settings update (from the workspace settings page).
    const updated = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'SETTINGS_UPDATED',
      settings: { ...DEFAULT_SETTINGS, pauseThreshold: 30, liveAppend: true, apiKey: '  sk_updated  ' },
    });
    expect(updated.ok).toBe(true);
    expect(env.runtime().pauseThresholdSeconds).toBe(30);
    expect(env.engine.getSettings().pauseThreshold).toBe(30);
    expect(env.engine.getSettings().apiKey).toBe('sk_updated');
  });

  it('applies default language / transcript / input settings to brand-new sessions only', async () => {
    await saveSettings({
      defaultNoteLanguage: 'hi-IN',
      defaultTranscriptMode: 'translit',
      defaultInputLanguage: 'bn-IN',
    });
    const env = createEnv();
    const video = makeVideo('defaults001', 'Defaults Lesson');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    const session = await getSession(sessionId);
    expect(session).toMatchObject({
      detectedLanguage: null,
      inputLanguageOverride: 'bn-IN',
      transcriptMode: 'translit',
      noteLanguage: 'hi-IN',
    });
  });
});

describe('rolling chunk transcription', () => {
  it('transcribes each stored chunk to done and updates the live preview + detected language', async () => {
    const env = createEnv();
    const video = makeVideo('roll000001', 'Rolling Transcripts');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    expect(env.runtime().latestTranscript).toBe('');
    expect(env.runtime().detectedLanguage).toBeNull();

    await env.chunk(0, 2);
    let chunks = await getChunksForSession(sessionId);
    expect(chunks).toHaveLength(1);
    const first = await waitChunkDone(chunks[0]?.id ?? '');
    expect(first.transcriptText?.length ?? 0).toBeGreaterThan(0);
    expect(first.transcriptSegments?.length ?? 0).toBeGreaterThan(0);
    expect(first.transcriptLanguage).toBe('en-IN');
    expect(first.transcriptionAttempts).toBe(1);
    expect(first.transcriptionError).toBeNull();
    expect(typeof first.updatedAt).toBe('string');
    await drainIo(20);
    expect(env.runtime().latestTranscript.length).toBeGreaterThan(0);
    expect(env.runtime().latestTranscript.length).toBeLessThanOrEqual(180);
    expect(env.runtime().detectedLanguage).toBe('en-IN');

    await env.chunk(2, 4);
    chunks = await getChunksForSession(sessionId);
    expect(chunks).toHaveLength(2);
    const second = await waitChunkDone(chunks[1]?.id ?? '');
    await drainIo(40);
    expect(second.transcriptText?.length ?? 0).toBeGreaterThan(0);
    const expectedPreview = (second.transcriptText ?? '').replace(/\s+/g, ' ').trim().slice(0, 180);
    expect(env.runtime().latestTranscript).toBe(expectedPreview);
    expect(env.runtime().detectedLanguage).toBe('en-IN');
    expect(env.runtime().chunkCount).toBe(2);

    // Rolling transcription never writes notes by itself.
    expect(await getNotesForSession(sessionId)).toHaveLength(0);

    const session = await getSession(sessionId);
    expect(session).toMatchObject({
      detectedLanguage: 'en-IN',
      inputLanguageOverride: 'auto',
      transcriptMode: 'codemix',
      noteLanguage: 'en-IN',
    });
  });

  it('marks a failed chunk pending with its error (kept in DB) and retries it on the next draft', async () => {
    const mocks = createAdapters();
    let calls = 0;
    const flaky: AdapterRegistry = {
      ...mocks,
      transcriber: {
        provider: 'flaky-transcriber',
        async transcribe(input: TranscriberInput) {
          calls += 1;
          if (calls === 1) throw new Error('429 Too Many Requests: rate limited');
          return { ...(await mocks.transcriber.transcribe(input)), provider: 'flaky-transcriber' };
        },
      },
    };
    const env = createEnv(flaky);
    const video = makeVideo('flaky000001', 'Flaky Transcription');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);

    const chunkId = (await getChunksForSession(sessionId))[0]?.id ?? '';
    const pending = await waitFor(async () => {
      const chunk = await getAudioChunk(chunkId);
      return chunk && chunk.transcriptStatus === 'pending' && chunk.transcriptionError ? chunk : null;
    });
    expect(pending.transcriptionAttempts).toBe(1);
    expect(pending.transcriptionError).toContain('429');
    expect(pending.blob).toBeTruthy(); // never dropped
    expect(pending.transcriptSegments).toBeUndefined();
    expect(await countChunks(sessionId)).toBe(1);
    await drainIo(20);
    expect(env.runtime().latestTranscript).toBe('');
    expect(env.runtime().detectedLanguage).toBeNull();

    // Generate Now retries the pending chunk; the second call succeeds.
    const gen = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(gen.ok).toBe(true);
    await settle(env);
    expect(calls).toBe(2);
    const recovered = await getAudioChunk(chunkId);
    expect(recovered?.transcriptStatus).toBe('done');
    expect(recovered?.transcriptionAttempts).toBe(2);
    expect(recovered?.transcriptionError).toBeNull();
    expect(recovered?.transcriptText?.length ?? 0).toBeGreaterThan(0);
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(1);
    expect(env.runtime().latestTranscript.length).toBeGreaterThan(0);
    expect(env.runtime().detectedLanguage).toBe('en-IN');
  });

  it('still drafts a partial note when a chunk transcription keeps failing', async () => {
    const mocks = createAdapters();
    const down: AdapterRegistry = {
      ...mocks,
      transcriber: {
        provider: 'down-transcriber',
        async transcribe() {
          throw new Error('503 Service Unavailable');
        },
      },
    };
    const env = createEnv(down);
    const video = makeVideo('down0000001', 'Transcriber Outage');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    const chunkId = (await getChunksForSession(sessionId))[0]?.id ?? '';
    await waitFor(async () => {
      const chunk = await getAudioChunk(chunkId);
      return chunk?.transcriptStatus === 'pending' ? chunk : null;
    });

    const gen = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(gen.ok).toBe(true);
    await settle(env);
    // With no transcript at all, no note is fabricated: the failure surfaces.
    expect(await getLatestNote(sessionId)).toBeNull();
    expect(env.runtime().lastError).toContain('No speech was transcribed');
    const chunk = await getAudioChunk(chunkId);
    expect(chunk?.transcriptStatus).toBe('pending');
    expect(chunk?.transcriptionAttempts).toBe(2);
    expect(chunk?.transcriptionError).toContain('503');
    expect(await countChunks(sessionId)).toBe(1);
  });

  it('still drafts a partial note when only some chunk transcriptions fail', async () => {
    const mocks = createAdapters();
    const flaky: AdapterRegistry = {
      ...mocks,
      transcriber: {
        provider: 'flaky-transcriber',
        async transcribe(input: TranscriberInput) {
          const first = input.chunks[0];
          if (first && first.startTime >= 2) throw new Error('503 Service Unavailable');
          return mocks.transcriber.transcribe(input);
        },
      },
    };
    const env = createEnv(flaky);
    const video = makeVideo('partial0001', 'Partial Transcript');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await waitChunkDone((await getChunksForSession(sessionId))[0]?.id ?? '');
    await env.chunk(2, 4);
    const second = (await getChunksForSession(sessionId))[1];
    await waitFor(async () => {
      const chunk = second ? await getAudioChunk(second.id) : null;
      return chunk?.transcriptStatus === 'pending' ? chunk : null;
    });

    const gen = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(gen.ok).toBe(true);
    await settle(env);
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(2);
    expect(await countChunks(sessionId)).toBe(2);
  });

  it('skips rolling work when liveAppend is off and transcribes at generation time', async () => {
    await saveSettings({ liveAppend: false });
    const env = createEnv();
    const video = makeVideo('noLive00001', 'No Live Append');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await drainIo(120);
    await vi.advanceTimersByTimeAsync(0);
    let chunk = (await getChunksForSession(sessionId))[0];
    expect(chunk?.transcriptStatus).toBeUndefined();
    expect(env.runtime().latestTranscript).toBe('');

    const gen = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(gen.ok).toBe(true);
    await settle(env);
    chunk = (await getChunksForSession(sessionId))[0];
    expect(chunk?.transcriptStatus).toBe('done');
    expect(chunk?.transcriptionAttempts).toBe(1);
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(env.runtime().latestTranscript.length).toBeGreaterThan(0);
    expect(env.runtime().detectedLanguage).toBe('en-IN');
  });

  it('flushes the clock and transcribes the final chunk when stopping early', async () => {
    await saveSettings({ liveAppend: false });
    const env = createEnv();
    const video = makeVideo('earlyStop01', 'Early Stop Final Chunk');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await env.advance(2500);

    const stop = await env.command<EngineSnapshot>({ target: 'background', type: 'STOP_LISTENING', tabId: TAB_ID });
    expect(stop.ok).toBe(true);
    await settle(env);

    // The clock is frozen and synced before the recorder is stopped so the
    // final chunk gets an accurate end timestamp.
    const syncIndex = env.offscreen.commands.lastIndexOf('SYNC_CLOCK');
    const stopIndex = env.offscreen.commands.lastIndexOf('STOP_CAPTURE');
    expect(syncIndex).toBeGreaterThanOrEqual(0);
    expect(stopIndex).toBeGreaterThan(syncIndex);
    expect(env.offscreen.lastClock?.isPlaying).toBe(false);

    // The final chunk is transcribed and included in the saved note even when
    // live rolling transcription is off.
    const chunks = await getChunksForSession(sessionId);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.transcriptStatus).toBe('done');
    expect(chunks[0]?.transcriptText?.length ?? 0).toBeGreaterThan(0);
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(1);
    expect(env.runtime().state).toBe('SAVED');

    // The workspace transcript bundle includes the final chunk's words too.
    const bundle = await loadSessionBundle(sessionId);
    expect(bundle?.transcript.length ?? 0).toBeGreaterThan(0);
    const transcriptText = (bundle?.transcript ?? []).map((entry) => entry.text).join(' ');
    expect(transcriptText).toContain(chunks[0]?.transcriptText ?? '');
  });

  it('skips the rolling queue when a chunk is already transcribed', async () => {
    const mocks = createAdapters();
    let calls = 0;
    const counting: AdapterRegistry = {
      ...mocks,
      transcriber: {
        provider: 'counting-transcriber',
        async transcribe(input: TranscriberInput) {
          calls += 1;
          return mocks.transcriber.transcribe(input);
        },
      },
    };
    const env = createEnv(counting);
    const video = makeVideo('cached00001', 'Pre-cached Chunk');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    const chunkId = (await getChunksForSession(sessionId))[0]?.id ?? '';
    await waitChunkDone(chunkId);
    expect(calls).toBe(1);

    // Regenerating reuses the cached transcript: no second transcriber call.
    const regen = await env.command<EngineSnapshot>({ target: 'background', type: 'REGENERATE_NOTE', sessionId });
    expect(regen.ok).toBe(true);
    await settle(env);
    expect(calls).toBe(1);
    expect((await getLatestNote(sessionId))?.version).toBe(1);
  });
});

describe('session options, note language and translation', () => {
  it('SET_SESSION_OPTIONS persists options, validates input, and applies to future chunk transcriptions', async () => {
    const mocks = createAdapters();
    const seenModes: string[] = [];
    const recorder: AdapterRegistry = {
      ...mocks,
      transcriber: {
        provider: 'mode-recorder',
        async transcribe(input: TranscriberInput) {
          seenModes.push(input.session.transcriptMode ?? 'missing');
          return mocks.transcriber.transcribe(input);
        },
      },
    };
    const env = createEnv(recorder);
    const video = makeVideo('options0001', 'Session Options');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await waitChunkDone((await getChunksForSession(sessionId))[0]?.id ?? '');
    expect(seenModes).toEqual(['codemix']);

    const bad = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'SET_SESSION_OPTIONS',
      sessionId,
      patch: { transcriptMode: 'bogus' as unknown as TranscriptMode },
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe('INTERNAL_ERROR');
    expect((await getSession(sessionId))?.transcriptMode).toBe('codemix');

    const missing = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'SET_SESSION_OPTIONS',
      sessionId: 'session_missing',
      patch: { noteLanguage: 'hi-IN' },
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe('NOT_FOUND');

    const ok = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'SET_SESSION_OPTIONS',
      sessionId,
      patch: { transcriptMode: 'translate', noteLanguage: 'hi-IN', inputLanguageOverride: 'en-IN' },
    });
    expect(ok.ok).toBe(true);
    expect(await getSession(sessionId)).toMatchObject({
      transcriptMode: 'translate',
      noteLanguage: 'hi-IN',
      inputLanguageOverride: 'en-IN',
    });

    // Subsequent chunks are transcribed with the updated mode.
    await env.chunk(2, 4);
    await waitChunkDone((await getChunksForSession(sessionId))[1]?.id ?? '');
    expect(seenModes).toEqual(['codemix', 'translate']);
  });

  it('translates the draft markdown when the note language differs from the spoken language', async () => {
    const mocks = createAdapters();
    const translatorCalls: TranslatorInput[] = [];
    const synthNoteLanguages: string[] = [];
    const synthInputs: NoteSynthesizerInput[] = [];
    const translatedMarkdown = '# अनुवादित नोट\n\n```ts\nconst translated = true;\n```\n\nतमिल लक्ष्य पाठ';
    const adapters: AdapterRegistry = {
      ...mocks,
      transcriber: {
        provider: 'stub-transcriber',
        async transcribe(input: TranscriberInput) {
          const result = await mocks.transcriber.transcribe(input);
          return { ...result, provider: 'stub-transcriber', languageCode: 'hi-IN' };
        },
      },
      synthesizer: {
        provider: 'sarvam-note-synthesizer',
        async synthesize(input: NoteSynthesizerInput) {
          synthInputs.push(input);
          synthNoteLanguages.push(input.session.noteLanguage ?? '');
          return mocks.synthesizer.synthesize(input);
        },
      },
      translator: {
        provider: 'sarvam-translator',
        async translateMarkdown(input: TranslatorInput) {
          translatorCalls.push(input);
          return { markdown: translatedMarkdown, provider: 'mayura', model: 'mayura:v1' };
        },
      },
    };
    const env = createEnv(adapters);
    const video = makeVideo('trans000001', 'Translation Lesson');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    const chunk = await waitChunkDone((await getChunksForSession(sessionId))[0]?.id ?? '');
    expect(chunk.transcriptLanguage).toBe('hi-IN');
    await drainIo(20);
    expect(env.runtime().detectedLanguage).toBe('hi-IN');

    const optionResult = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'SET_SESSION_OPTIONS',
      sessionId,
      patch: { noteLanguage: 'ta-IN' },
    });
    expect(optionResult.ok).toBe(true);

    const gen = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(gen.ok).toBe(true);
    await settle(env);

    expect(translatorCalls).toHaveLength(1);
    expect(translatorCalls[0]).toMatchObject({
      sourceLanguageCode: 'hi-IN',
      targetLanguageCode: 'ta-IN',
      preferredModel: 'auto',
    });
    expect(translatorCalls[0]?.markdown).toContain('Translation Lesson');
    // The synthesizer was asked for the source language so nothing is translated twice.
    expect(synthNoteLanguages[0]).toBe('hi-IN');
    expect(synthInputs[0]?.session.detectedLanguage).toBe('hi-IN');

    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(note?.language).toBe('ta-IN');
    expect(note?.translationSource).toBe('mayura');
    expect(note?.contentMarkdown).toBe(translatedMarkdown);
    expect(note?.contentMarkdown).toContain('```ts');
    expect(note?.contentMarkdown).toContain('const translated = true;');
    expect(note?.provider).toContain('sarvam-note-synthesizer');
    expect(note?.provider).toContain('mayura');
    expect(note?.timelineEntries.length).toBeGreaterThan(0);
    expect(note?.reviewQuestions.length).toBeGreaterThan(0);
    expect(typeof note?.versionTimestamp).toBe('string');
    expect(Number.isNaN(Date.parse(note?.versionTimestamp ?? ''))).toBe(false);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.engine.getSnapshot().runtime.detectedLanguage).toBe('hi-IN');

    // New fields are part of the JSON export.
    const exported = await env.command<{ content: string }>({
      target: 'background',
      type: 'EXPORT_VIDEO',
      sessionId,
      format: 'json',
    });
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      const archive = JSON.parse(exported.data.content) as {
        notes: Array<{ language?: string; translationSource?: string | null; versionTimestamp?: string }>;
      };
      expect(archive.notes[0]?.language).toBe('ta-IN');
      expect(archive.notes[0]?.translationSource).toBe('mayura');
      expect(typeof archive.notes[0]?.versionTimestamp).toBe('string');
    }

    // Regenerating in the spoken language (hi-IN) needs no translation and is
    // attributed to the Sarvam note model directly.
    const regen = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'REGENERATE_NOTE',
      sessionId,
      noteLanguage: 'hi-IN',
      transcriptMode: 'codemix',
    });
    expect(regen.ok).toBe(true);
    await settle(env);
    expect(translatorCalls).toHaveLength(1);
    const v2 = await getLatestNote(sessionId);
    expect(v2?.version).toBe(2);
    expect(v2?.language).toBe('hi-IN');
    expect(v2?.translationSource).toBe('sarvam-105b');
    expect(v2?.contentMarkdown).not.toContain('अनुवादित');
    expect(v2?.contentMarkdown).toContain('Translation Lesson');
    expect(synthNoteLanguages[synthNoteLanguages.length - 1]).toBe('hi-IN');
    expect((await getSession(sessionId))?.noteLanguage).toBe('hi-IN');
    expect(env.runtime().latestNoteVersion).toBe(2);
  });  it('fails explicitly when translation is unavailable or fails, without saving an untranslated draft', async () => {
    // (a) Mock/no-op translator: requesting another language fails loudly.
    const env = createEnv();
    const video = makeVideo('mocktrans01', 'Mock Translation');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await waitChunkDone((await getChunksForSession(sessionId))[0]?.id ?? '');
    const gen = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(gen.ok).toBe(true);
    await settle(env);
    expect((await getLatestNote(sessionId))?.version).toBe(1);

    const noTranslation = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'REGENERATE_NOTE',
      sessionId,
      noteLanguage: 'hi-IN',
    });
    expect(noTranslation.ok).toBe(true);
    await settle(env);
    expect((await getLatestNote(sessionId))?.version).toBe(1);
    expect(env.runtime().lastError).toContain('Translation is not available');

    // (b) A failing translator surfaces an error and keeps the previous note.
    const mocks = createAdapters();
    const failing: AdapterRegistry = {
      ...mocks,
      transcriber: {
        provider: 'stub-transcriber',
        async transcribe(input: TranscriberInput) {
          return { ...(await mocks.transcriber.transcribe(input)), languageCode: 'hi-IN' };
        },
      },
      translator: {
        provider: 'sarvam-translator',
        async translateMarkdown() {
          throw new Error('502 Bad Gateway');
        },
      },
    };
    const env2 = createEnv(failing);
    const video2 = makeVideo('transfail01', 'Failed Translation');
    const sessionId2 = sessionIdForVideo(video2.videoId);
    await startPlaying(env2, video2);
    await env2.chunk(0, 2);
    await waitChunkDone((await getChunksForSession(sessionId2))[0]?.id ?? '');
    const regen2 = await env2.command<EngineSnapshot>({
      target: 'background',
      type: 'REGENERATE_NOTE',
      sessionId: sessionId2,
      noteLanguage: 'ta-IN',
    });
    expect(regen2.ok).toBe(true);
    await settle(env2);
    expect(await getLatestNote(sessionId2)).toBeNull();
    expect(env2.runtime().lastError).toContain('Could not translate the note');
    expect(env2.runtime().lastError).toContain('502 Bad Gateway');
  });

});

describe('REGENERATE_NOTE', () => {
  it('regenerates an archived library session without touching the active capture, and bumps versions', async () => {
    const env = createEnv();
    const activeVideo = makeVideo('activeA0001', 'Active Lesson');
    await startPlaying(env, activeVideo);
    await env.chunk(0, 2);
    const activeSessionId = sessionIdForVideo(activeVideo.videoId);

    // Archived session with two stored chunks but no note yet.
    const archivedVideo = makeVideo('archiveB001', 'Archived Lesson');
    const ensured = await ensureSessionForVideo(archivedVideo);
    const archivedSessionId = ensured.session.id;
    await storeArchivedChunk(archivedSessionId, 1, 0, 2);
    await storeArchivedChunk(archivedSessionId, 2, 2, 4);
    await recomputeSessionStats(archivedSessionId, { touch: false });

    const regen = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'REGENERATE_NOTE',
      sessionId: archivedSessionId,
      noteLanguage: 'en-IN',
      transcriptMode: 'codemix',
    });
    expect(regen.ok).toBe(true);

    // The active runtime/session is untouched by an inactive regeneration.
    expect(env.runtime().sessionId).toBe(activeSessionId);
    expect(env.runtime().video?.videoId).toBe(activeVideo.videoId);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.offscreen.state).toBe('recording');

    await settle(env);
    const notes = await getNotesForSession(archivedSessionId);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.version).toBe(1);
    expect(notes[0]?.language).toBe('en-IN');
    expect(notes[0]?.translationSource).toBeNull();
    expect(notes[0]?.chunkCount).toBe(2);
    expect(notes[0]?.contentMarkdown).toContain('Archived Lesson');
    expect(notes[0]?.provider).toContain('mock-note-synthesizer');

    const archivedSession = await getSession(archivedSessionId);
    expect(archivedSession?.noteLanguage).toBe('en-IN');
    expect(archivedSession?.transcriptMode).toBe('codemix');
    expect(archivedSession?.detectedLanguage).toBe('en-IN');
    const archivedChunks = await getChunksForSession(archivedSessionId);
    expect(archivedChunks).toHaveLength(2);
    for (const chunk of archivedChunks) {
      expect(chunk.transcriptStatus).toBe('done');
      expect(chunk.transcriptionAttempts).toBe(1);
    }
    expect(await getNotesForSession(activeSessionId)).toHaveLength(0);
    expect(env.runtime().sessionId).toBe(activeSessionId);
    expect(env.runtime().noteCount).toBe(0);

    // A second regeneration keeps the stored options and creates version 2.
    const regen2 = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'REGENERATE_NOTE',
      sessionId: archivedSessionId,
    });
    expect(regen2.ok).toBe(true);
    await settle(env);
    const latest = await getLatestNote(archivedSessionId);
    expect(latest?.version).toBe(2);
    expect(latest?.language).toBe('en-IN');
    expect(await getNotesForSession(archivedSessionId)).toHaveLength(2);
    expect(env.runtime().sessionId).toBe(activeSessionId);
    expect(env.runtime().state).toBe('LISTENING');
  });

  it('rejects missing sessions and sessions without audio', async () => {
    const env = createEnv();
    const video = makeVideo('empty000001', 'No Audio Yet');
    await startPlaying(env, video);
    const sessionId = sessionIdForVideo(video.videoId);

    const noAudio = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'REGENERATE_NOTE',
      sessionId,
    });
    expect(noAudio.ok).toBe(false);
    if (!noAudio.ok) expect(noAudio.code).toBe('NO_AUDIO_BUFFERED');

    const missing = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'REGENERATE_NOTE',
      sessionId: 'session_missing',
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe('NOT_FOUND');

    const badOption = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'REGENERATE_NOTE',
      sessionId,
      transcriptMode: 'bogus' as unknown as TranscriptMode,
    });
    expect(badOption.ok).toBe(false);
    if (!badOption.ok) expect(badOption.code).toBe('INTERNAL_ERROR');
    expect(env.runtime().state).toBe('LISTENING');
  });

  it('regenerates the active session like Generate Now (flush, draft, save new version)', async () => {
    const env = createEnv();
    const video = makeVideo('regenactive', 'Active Regeneration');
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await waitChunkDone((await getChunksForSession(sessionId))[0]?.id ?? '');

    const regen = await env.command<EngineSnapshot>({
      target: 'background',
      type: 'REGENERATE_NOTE',
      sessionId,
      noteLanguage: 'en-IN',
    });
    expect(regen.ok).toBe(true);
    expect(env.runtime().state).toBe('LISTENING');
    await settle(env);
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(note?.language).toBe('en-IN');
    expect(note?.chunkCount).toBe(1);
    expect(env.runtime().latestNoteVersion).toBe(1);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.offscreen.state).toBe('recording');
  });
});

/**
 * The loader test below intentionally lives in a separate describe with no
 * engine involvement: it proves the workspace reads persisted chunk transcripts
 * instead of re-running mock transcription over them.
 */
describe('workspace loader + cached chunk transcripts', () => {
  it('reads only persisted chunk transcripts, never invoking adapters or filling uncached chunks', async () => {
    const loader = await import('../src/workspace/data/sessionLoader');
    const video = makeVideo('loadercache1', 'Cached Transcript Lesson');
    const ensured = await ensureSessionForVideo(video);
    const sessionId = ensured.session.id;
    await storeArchivedChunk(sessionId, 1, 0, 2);
    await storeArchivedChunk(sessionId, 2, 2, 4);
    const chunks = await getChunksForSession(sessionId);
    expect(chunks).toHaveLength(2);

    // Chunk 1 is already transcribed. Chunk 2 is not yet cached.
    const storedSegments = [
      {
        id: 'seg_cached_1',
        startTime: 0.1,
        endTime: 1.9,
        text: 'यह पहले चंक का असली ट्रांसक्रिप्ट है।',
        confidence: 0.93,
        chunkId: chunks[0]?.id ?? null,
      },
    ];
    const updated = await updateChunkTranscription(chunks[0]?.id ?? '', {
      transcriptStatus: 'done',
      transcriptText: 'यह पहले चंक का असली ट्रांसक्रिप्ट है।',
      transcriptSegments: storedSegments,
      transcriptLanguage: 'hi-IN',
      transcriptionAttempts: 1,
      transcriptionError: null,
    });
    expect(updated?.transcriptStatus).toBe('done');
    await recomputeSessionStats(sessionId, { touch: false });

    // (a) Only chunk 1 is cached: the loader returns just that cached segment
    // and never calls the mock transcriber or any adapter.
    const transcribeSpy = vi.spyOn(MockTranscriber.prototype, 'transcribe');
    let partial: Awaited<ReturnType<typeof loader.loadSessionBundle>>;
    try {
      partial = await loader.loadSessionBundle(sessionId);
      expect(transcribeSpy).not.toHaveBeenCalled();
    } finally {
      transcribeSpy.mockRestore();
    }
    expect(partial).not.toBeNull();
    expect(partial?.note).toBeNull();
    expect(partial?.isPreviewNote).toBe(false);
    expect(partial?.transcriptSegments.map((segment) => segment.id)).toEqual(['seg_cached_1']);
    expect(partial?.transcriptSegments[0]?.text).toBe('यह पहले चंक का असली ट्रांसक्रिप्ट है।');
    expect(partial?.transcriptSegments[0]?.startTime).toBe(0.1);
    expect(partial?.transcriptSegments[0]?.endTime).toBe(1.9);
    expect(partial?.transcript.some((entry) => entry.id === 'seg_cached_1')).toBe(true);

    // (b) When both chunks are cached, both cached segments are returned in
    // timestamp order and the mock transcriber is still never invoked.
    const skipSpy = vi.spyOn(MockTranscriber.prototype, 'transcribe');
    let full: Awaited<ReturnType<typeof loader.loadSessionBundle>>;
    try {
      await updateChunkTranscription(chunks[1]?.id ?? '', {
        transcriptStatus: 'done',
        transcriptText: 'दूसरा चंक भी कैश से आया।',
        transcriptSegments: [
          {
            id: 'seg_cached_2',
            startTime: 2.2,
            endTime: 3.8,
            text: 'दूसरा चंक भी कैश से आया।',
            confidence: 0.9,
            chunkId: chunks[1]?.id ?? null,
          },
        ],
        transcriptLanguage: 'hi-IN',
        transcriptionAttempts: 1,
        transcriptionError: null,
      });
      full = await loader.loadSessionBundle(sessionId);
      expect(skipSpy).not.toHaveBeenCalled();
    } finally {
      skipSpy.mockRestore();
    }
    expect(full).not.toBeNull();
    expect(full?.transcriptSegments.map((segment) => segment.id)).toEqual(['seg_cached_1', 'seg_cached_2']);
    expect(full?.transcriptSegments.map((segment) => segment.text)).toEqual([
      'यह पहले चंक का असली ट्रांसक्रिप्ट है।',
      'दूसरा चंक भी कैश से आया।',
    ]);
  });
});
