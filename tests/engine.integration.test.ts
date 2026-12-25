import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AudioChunkSummary,
  BackgroundCommand,
  CommandResult,
  ContentStateSnapshot,
  EngineSnapshot,
  FrameResultResponse,
  LibraryData,
  OffscreenCommand,
  OffscreenCommandData,
  OffscreenCommandResponse,
  VideoMetadata,
  YouTubeEvent,
} from '../src/shared/types';
import { PAUSE_DEBOUNCE_MS } from '../src/shared/constants';
import {
  clearAllData,
  countChunks,
  getLatestNote,
  getLibraryData,
  getNotesForSession,
  getFramesForSession,
  getSession,
  storeAudioChunk,
} from '../src/storage/repository';
import { sessionIdForVideo } from '../src/shared/ids';
import { createAdapters, type AdapterRegistry } from '../src/adapters';

type EngineModule = typeof import('../src/background/engine');
let EngineClass: EngineModule['Engine'];

const TAB_ID = 7;

function makeVideo(id: string, overrides: Partial<VideoMetadata> = {}): VideoMetadata {
  const playlistId = overrides.playlistId ?? null;
  const playlistTitle = overrides.playlistTitle ?? null;
  const playlistIndex = overrides.playlistIndex ?? null;
  const baseUrl = `https://www.youtube.com/watch?v=${id}`;
  const url = playlistId ? `${baseUrl}&list=${playlistId}${playlistIndex ? `&index=${playlistIndex}` : ''}` : baseUrl;
  return {
    videoId: id,
    title: `Understanding ${id}`,
    channel: 'Mock Lecture Channel',
    url,
    duration: 120,
    description: 'A mock lecture description for deterministic adapter tests.',
    chapters: [{ time: 0, title: 'Introduction' }],
    source: 'watch',
    ...overrides,
    playlistId,
    playlistTitle,
    playlistIndex,
  };
}

function makeGenericVideo(id: string, overrides: Partial<VideoMetadata> = {}): VideoMetadata {
  return {
    videoId: id,
    title: 'Generic Lesson One',
    channel: 'course.example',
    url: 'https://course.example/lesson/1',
    duration: 120,
    description: 'A generic video description for deterministic adapter tests.',
    chapters: [],
    source: 'unknown',
    playlistId: null,
    playlistTitle: null,
    playlistIndex: null,
    sourceType: 'generic',
    ...overrides,
  };
}

/** Minimal valid JPEG (SOI + SOF0 with the given dimensions + EOI) as a data URL. */
function tinyJpegDataUrl(width: number, height: number): string {
  const bytes = [
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03,
    0x01, 0x22, 0x00,
    0x02, 0x11, 0x01,
    0x03, 0x11, 0x01,
    0xff, 0xd9,
  ];
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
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
  private runCounter = 0;

  reset(): void {
    this.hasStream = false;
    this.sessionId = null;
    this.state = 'idle';
    this.runId = null;
    this.seq = 0;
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
      const data = await this.execute(command);
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async execute(command: OffscreenCommand): Promise<OffscreenCommandData> {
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
        return { ok: true };
      default: {
        const exhaustive: never = command;
        throw new Error(`Unknown command ${JSON.stringify(exhaustive)}`);
      }
    }
  }

  /** Test helper: behave like a MediaRecorder timeslice writing straight to IndexedDB. */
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

interface FakeEnv {
  engine: import('../src/background/engine').Engine;
  offscreen: FakeOffscreen;
  state: ContentStateSnapshot | null;
  tabUrl: string;
  mediaTime: number;
  currentFrame: () => FrameResultResponse;
  setTabState: (snapshot: ContentStateSnapshot | null, tabUrl?: string) => void;
  command: <T>(command: BackgroundCommand) => Promise<CommandResult<T>>;
  content: (event: YouTubeEvent) => Promise<void>;
  chunk: (start: number, end: number) => Promise<void>;
  tick: (currentTime: number, isPlaying: boolean, opts?: { isAd?: boolean; duration?: number; playbackRate?: number }) => Promise<void>;
  play: (currentTime: number) => Promise<void>;
  pause: (currentTime: number) => Promise<void>;
  seek: (currentTime: number, isPlaying?: boolean) => Promise<void>;
  ended: (currentTime: number) => Promise<void>;
  adStart: () => Promise<void>;
  adEnd: (currentTime: number, isPlaying: boolean) => Promise<void>;
  sceneChanged: (currentTime: number, difference?: number) => Promise<void>;
  videoLoaded: (video: VideoMetadata, opts?: { currentTime?: number; isPlaying?: boolean; isAd?: boolean }) => Promise<void>;
  advance: (ms: number) => Promise<void>;
  runtime: () => EngineSnapshot['runtime'];
  snapshot: () => EngineSnapshot;
}

interface HarnessGlobals {
  sessionStore: Map<string, unknown>;
  localStore: Map<string, unknown>;
  offscreen: FakeOffscreen;
  exists: { value: boolean };
  envState: {
    state: ContentStateSnapshot | null;
    tabUrl: string;
    frameTime: () => number;
    engine: import('../src/background/engine').Engine | null;
    /** Simulates whether a content script is already listening on the tab. */
    contentInjected: boolean;
    frameMode: 'canvas' | 'fail';
    visibleTabDataUrl: string | null;
    captureVisibleTabCalls: number;
    executeScriptCalls: number;
    lastExecuteScriptDetails: unknown;
    executeScriptError: string | null;
  };
}

const g = globalThis as unknown as { __ambientHarness?: HarnessGlobals; chrome: unknown };

async function drainIo(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await drainIo(80);
}

beforeAll(async () => {
  const offscreen = new FakeOffscreen();
  const harness: HarnessGlobals = {
    sessionStore: new Map(),
    localStore: new Map(),
    offscreen,
    exists: { value: false },
    envState: {
      state: null,
      tabUrl: 'https://www.youtube.com/',
      frameTime: () => 0,
      engine: null,
      contentInjected: true,
      frameMode: 'canvas',
      visibleTabDataUrl: null,
      captureVisibleTabCalls: 0,
      executeScriptCalls: 0,
      lastExecuteScriptDetails: null,
      executeScriptError: null,
    },
  };
  g.__ambientHarness = harness;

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
      // Mirrors chrome.storage.local: settings live here (empty = defaults).
      local: {
        get: async (key: string | string[] | Record<string, unknown> | null) => {
          if (typeof key === 'string') return { [key]: harness.localStore.get(key) };
          const keys = Array.isArray(key) ? key : key && typeof key === 'object' ? Object.keys(key) : [...harness.localStore.keys()];
          const result: Record<string, unknown> = {};
          for (const name of keys) {
            if (harness.localStore.has(name)) result[name] = harness.localStore.get(name);
          }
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
    scripting: {
      executeScript: async (details: unknown) => {
        harness.envState.executeScriptCalls += 1;
        harness.envState.lastExecuteScriptDetails = details;
        if (harness.envState.executeScriptError) throw new Error(harness.envState.executeScriptError);
        harness.envState.contentInjected = true;
        return [];
      },
    },
    tabs: {
      get: async (tabId: number) => ({ id: tabId, url: harness.envState.tabUrl, title: 'Fake tab', windowId: 1 }),
      captureVisibleTab: async (_windowId?: number, _options?: unknown) => {
        harness.envState.captureVisibleTabCalls += 1;
        if (!harness.envState.visibleTabDataUrl) throw new Error('Cannot access active tab');
        return harness.envState.visibleTabDataUrl;
      },
      sendMessage: async (_tabId: number, message: { type?: string }): Promise<unknown> => {
        if (!harness.envState.contentInjected) {
          throw new Error('Could not establish connection. Receiving end does not exist.');
        }
        switch (message.type) {
          case 'GET_CONTENT_STATE':
            return harness.envState.state;
          case 'SET_OBSERVING':
            return { ok: true, observing: true };
          case 'PING_CONTENT':
            return { ok: true, contentVersion: 'test' };
          case 'CAPTURE_FRAME_REQUEST': {
            if (harness.envState.frameMode === 'fail' || !harness.envState.state?.video) {
              return { ok: false, error: 'Frame capture failed in test harness' } satisfies FrameResultResponse;
            }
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
  const h = g.__ambientHarness as HarnessGlobals;
  h.sessionStore.clear();
  h.localStore.clear();
  h.offscreen.reset();
  h.exists.value = false;
  h.envState.state = null;
  h.envState.tabUrl = 'https://www.youtube.com/';
  h.envState.contentInjected = true;
  h.envState.frameMode = 'canvas';
  h.envState.visibleTabDataUrl = null;
  h.envState.captureVisibleTabCalls = 0;
  h.envState.executeScriptCalls = 0;
  h.envState.lastExecuteScriptDetails = null;
  h.envState.executeScriptError = null;
  await clearAllData();
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * Existing end-to-end tests exercise tiny 2–20s clips, so they construct the
 * engine with the short/casual visibility threshold disabled. Threshold
 * behavior has its own explicit tests below.
 */
function createTestEngine(adapters: AdapterRegistry = createAdapters(), visibilityThresholdSeconds = 0) {
  return new EngineClass(adapters, { visibilityThresholdSeconds });
}

function createEnv(adapters: AdapterRegistry = createAdapters(), visibilityThresholdSeconds = 0): FakeEnv {
  const h = g.__ambientHarness as HarnessGlobals;
  const offscreen = h.offscreen;
  const engine = createTestEngine(adapters, visibilityThresholdSeconds);
  h.envState.engine = engine;
  const env: FakeEnv = {
    engine,
    offscreen,
    state: null,
    tabUrl: 'https://www.youtube.com/',
    mediaTime: 0,
    currentFrame: () => ({
      ok: true,
      frame: {
        dataUrl: 'data:image/jpeg;base64,AAAA',
        mimeType: 'image/jpeg',
        width: 1280,
        height: 720,
        sizeBytes: 24576,
        videoTime: env.mediaTime,
      },
    }),
    setTabState(snapshot, tabUrl) {
      env.state = snapshot;
      h.envState.state = snapshot;
      env.tabUrl = tabUrl ?? snapshot?.video?.url ?? 'https://www.youtube.com/';
      h.envState.tabUrl = env.tabUrl;
      env.mediaTime = snapshot?.currentTime ?? 0;
    },
    async command<T>(command: BackgroundCommand) {
      return (await engine.handleCommand(command)) as CommandResult<T>;
    },
    async content(event) {
      if ('currentTime' in event && event.currentTime !== undefined) env.mediaTime = event.currentTime;
      h.envState.frameTime = () => env.mediaTime;
      await engine.handleContentEventFromTab(TAB_ID, event);
      await drainIo(4);
    },
    async chunk(start, end) {
      const summary = await offscreen.emitChunk(start, end);
      if (!summary) return;
      await engine.handleOffscreenEvent({ type: 'AUDIO_CHUNK_STORED', chunk: summary });
      await drainIo(4);
    },
    async tick(currentTime, isPlaying, opts = {}) {
      const video = env.state?.video;
      if (!video) throw new Error('No tab state');
      await env.content({
        type: 'TICK',
        at: Date.now(),
        url: env.tabUrl,
        videoId: video.videoId,
        currentTime,
        duration: opts.duration ?? video.duration,
        isPlaying,
        isAd: opts.isAd ?? false,
        playbackRate: opts.playbackRate ?? 1,
      });
    },
    async play(currentTime) {
      const video = env.state?.video;
      if (!video) throw new Error('No tab state');
      await env.content({ type: 'PLAY', at: Date.now(), url: env.tabUrl, videoId: video.videoId, currentTime, duration: video.duration, playbackRate: 1 });
    },
    async pause(currentTime) {
      const video = env.state?.video;
      if (!video) throw new Error('No tab state');
      await env.content({ type: 'PAUSE', at: Date.now(), url: env.tabUrl, videoId: video.videoId, currentTime, duration: video.duration, playbackRate: 1 });
    },
    async seek(currentTime, isPlaying = true) {
      const video = env.state?.video;
      if (!video) throw new Error('No tab state');
      await env.content({ type: 'SEEK', at: Date.now(), url: env.tabUrl, videoId: video.videoId, currentTime, duration: video.duration, isPlaying });
    },
    async ended(currentTime) {
      const video = env.state?.video;
      if (!video) throw new Error('No tab state');
      await env.content({ type: 'ENDED', at: Date.now(), url: env.tabUrl, videoId: video.videoId, currentTime, duration: video.duration });
    },
    async adStart() {
      const video = env.state?.video;
      await env.content({ type: 'AD_START', at: Date.now(), url: env.tabUrl, videoId: video?.videoId ?? null });
    },
    async adEnd(currentTime, isPlaying) {
      const video = env.state?.video;
      await env.content({
        type: 'AD_END',
        at: Date.now(),
        url: env.tabUrl,
        videoId: video?.videoId ?? null,
        currentTime,
        duration: video?.duration ?? 0,
        isPlaying,
      });
    },
    async sceneChanged(currentTime, difference = 0.27) {
      const video = env.state?.video;
      if (!video) throw new Error('No tab state');
      await env.content({
        type: 'SCENE_CHANGED',
        at: Date.now(),
        url: env.tabUrl,
        videoId: video.videoId,
        currentTime,
        difference,
        cause: 'visual',
      });
    },
    async videoLoaded(video, opts = {}) {
      const snapshot = snapshotFor(video, { currentTime: opts.currentTime ?? 0, isPlaying: opts.isPlaying ?? true, isAd: opts.isAd ?? false });
      env.setTabState(snapshot, video.url);
      await env.content({
        type: 'VIDEO_LOADED',
        at: Date.now(),
        url: video.url,
        videoId: video.videoId,
        video,
        currentTime: snapshot.currentTime,
        duration: snapshot.duration,
        isPlaying: snapshot.isPlaying,
        isAd: snapshot.isAd,
        playbackRate: 1,
      });
    },
    async advance(ms) {
      await advance(ms);
    },
    runtime: () => env.engine.getSnapshot().runtime,
    snapshot: () => env.engine.getSnapshot(),
  };
  h.envState.frameTime = () => 0;
  return env;
}

async function startPlaying(env: FakeEnv, video: VideoMetadata): Promise<void> {
  env.setTabState(snapshotFor(video, { isPlaying: true, currentTime: 0 }));
  const result = await env.command<EngineSnapshot>({ target: 'background', type: 'START_LISTENING', tabId: TAB_ID });
  expect(result.ok).toBe(true);
  await drainIo(2);
}

async function startPaused(env: FakeEnv, video: VideoMetadata): Promise<void> {
  env.setTabState(snapshotFor(video, { isPlaying: false, currentTime: 0 }));
  const result = await env.command<EngineSnapshot>({ target: 'background', type: 'START_LISTENING', tabId: TAB_ID });
  expect(result.ok).toBe(true);
  await drainIo(2);
}

async function pauseAndWaitForNote(env: FakeEnv, currentTime: number): Promise<void> {
  await env.pause(currentTime);
  expect(env.runtime().state).toBe('PAUSED_BUFFERING');
  await env.advance(PAUSE_DEBOUNCE_MS + 120);
  await env.advance(50);
}

describe('Engine end-to-end (mock adapters + real IndexedDB repository)', () => {
  it('buffers chunks, debounces pauses, saves a draft note, and resumes without duplicating sessions', async () => {
    const env = createEnv();
    const video = makeVideo('vidE2E00001', { title: 'Neural Networks from Scratch' });
    await startPlaying(env, video);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.runtime().captureAttached).toBe(true);
    expect(env.offscreen.state).toBe('recording');

    await env.chunk(0, 2);
    await env.chunk(2, 4);
    await env.tick(4, true);
    expect(env.runtime().chunkCount).toBe(2);
    expect(env.runtime().bufferedSeconds).toBe(4);

    // Short pause: debounce must not generate anything.
    await env.pause(4);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    expect(env.offscreen.state).toBe('paused');
    await env.advance(900);
    expect(await getNotesForSession(sessionIdForVideo(video.videoId))).toHaveLength(0);

    // Resume before deadline; no generation, same recorder run resumes.
    await env.play(4.1);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.offscreen.state).toBe('recording');
    await env.advance(PAUSE_DEBOUNCE_MS + 200);
    expect(await getNotesForSession(sessionIdForVideo(video.videoId))).toHaveLength(0);

    await env.chunk(4, 6);
    await env.tick(6, true);
    await pauseAndWaitForNote(env, 6);
    expect(env.runtime().state).toBe('SAVED');
    expect(env.offscreen.state).toBe('idle');
    expect(env.runtime().latestNoteVersion).toBe(1);
    expect(env.runtime().noteCount).toBe(1);
    expect(env.runtime().chunkCount).toBe(3);
    expect(env.runtime().bufferedSeconds).toBe(6);
    expect(env.runtime().dirtyChunks).toBe(false);

    const sessionId = sessionIdForVideo(video.videoId);
    const note = await getLatestNote(sessionId);
    expect(note).not.toBeNull();
    expect(note?.version).toBe(1);
    expect(note?.status).toBe('draft');
    expect(note?.contentMarkdown).toContain('Neural Networks from Scratch');
    expect(note?.contentMarkdown).toContain('Mock');
    expect(note?.chunkCount).toBe(3);
    expect(note?.timelineEntries.length).toBeGreaterThan(0);
    expect(note?.reviewQuestions.length).toBeGreaterThan(0);
    // No scene changes or 18s sampling boundary happened in this 6s clip, and
    // flush no longer grabs the current frame — so no frames were captured.
    const frames = await getFramesForSession(sessionId);
    expect(frames).toHaveLength(0);
    expect(note?.frameIds).toEqual([]);
    expect((await countChunks(sessionId))).toBe(3);

    // Resume after SAVED -> same session, new version on the next pause.
    await env.play(6);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.offscreen.state).toBe('recording');
    await env.chunk(6, 8);
    await env.tick(8, true);
    await pauseAndWaitForNote(env, 8);
    expect(env.runtime().state).toBe('SAVED');
    expect(env.runtime().latestNoteVersion).toBe(2);
    expect(env.runtime().noteCount).toBe(2);
    expect(env.runtime().chunkCount).toBe(4);
    expect(env.runtime().bufferedSeconds).toBe(8);

    const notes = await getNotesForSession(sessionId);
    expect(notes.map((n) => n.version)).toEqual([2, 1]);
    expect(notes[0]?.chunkCount).toBe(4);

    const library = await getLibraryData();
    expect(library.standalone).toHaveLength(1);
    expect(library.standalone[0]?.videoId).toBe(video.videoId);
    expect(library.standalone[0]?.noteCount).toBe(2);
    expect(library.playlists).toHaveLength(0);
  });

  it('stores playlist videos in a dedicated playlist group and standalone videos separately', async () => {
    const env = createEnv();
    const first = makeVideo('plVid000001', {
      title: 'Linear Algebra Lesson 1',
      playlistId: 'PL_MATH_101',
      playlistTitle: 'Linear Algebra 101',
      playlistIndex: 1,
    });
    await startPlaying(env, first);
    await env.chunk(0, 2);
    await env.chunk(2, 4);
    await pauseAndWaitForNote(env, 4);
    expect(env.runtime().state).toBe('SAVED');

    let library = await getLibraryData();
    expect(library.playlists).toHaveLength(1);
    expect(library.playlists[0]?.playlist.id).toBe('PL_MATH_101');
    expect(library.playlists[0]?.playlist.title).toBe('Linear Algebra 101');
    expect(library.playlists[0]?.sessions.map((s) => s.videoId)).toEqual(['plVid000001']);
    expect(library.standalone).toHaveLength(0);

    // Switch to a standalone video on the same captured tab.
    const standalone = makeVideo('stand000001', { title: 'Standalone Deep Dive' });
    await env.videoLoaded(standalone, { currentTime: 0, isPlaying: true });
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.runtime().captureAttached).toBe(true);
    expect(env.runtime().video?.videoId).toBe('stand000001');
    expect(env.runtime().playlistTitle).toBeNull();
    expect(env.offscreen.state).toBe('recording');

    await env.chunk(0, 2);
    await pauseAndWaitForNote(env, 2);

    library = await getLibraryData();
    expect(library.playlists).toHaveLength(1);
    expect(library.playlists[0]?.sessions.map((s) => s.videoId)).toEqual(['plVid000001']);
    expect(library.standalone.map((s) => s.videoId)).toEqual(['stand000001']);
    expect(library.standalone[0]?.noteCount).toBe(1);
    expect(await getNotesForSession(sessionIdForVideo('plVid000001'))).toHaveLength(1);
    expect(await getNotesForSession(sessionIdForVideo('stand000001'))).toHaveLength(1);

    // Switch to a second video in the same playlist; order follows index.
    const second = makeVideo('plVid000002', {
      title: 'Linear Algebra Lesson 2',
      playlistId: 'PL_MATH_101',
      playlistTitle: 'Linear Algebra 101',
      playlistIndex: 2,
    });
    await env.videoLoaded(second, { currentTime: 0, isPlaying: true });
    expect(env.runtime().state).toBe('LISTENING');
    await env.chunk(0, 2);
    await pauseAndWaitForNote(env, 2);
    library = await getLibraryData();
    expect(library.playlists[0]?.sessions.map((s) => s.videoId)).toEqual(['plVid000001', 'plVid000002']);
    expect(library.standalone.map((s) => s.videoId)).toEqual(['stand000001']);
  });

  it('generates the previous session when switching videos mid-playback and keeps buffering the new one', async () => {
    const env = createEnv();
    const first = makeVideo('switch00001', { title: 'First Video' });
    await startPlaying(env, first);
    await env.chunk(0, 2);
    await env.chunk(2, 4);

    const second = makeVideo('switch00002', { title: 'Second Video' });
    await env.videoLoaded(second, { currentTime: 0, isPlaying: true });
    await env.advance(20);
    await drainIo(12);
    expect(env.runtime().video?.videoId).toBe('switch00002');
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.offscreen.sessionId).toBe(sessionIdForVideo('switch00002'));

    const firstNote = await getLatestNote(sessionIdForVideo('switch00001'));
    expect(firstNote).not.toBeNull();
    expect(firstNote?.version).toBe(1);
    expect(firstNote?.chunkCount).toBe(2);
    expect(env.runtime().latestNoteVersion).toBeNull(); // new video has no note yet

    await env.chunk(0, 2);
    await pauseAndWaitForNote(env, 2);
    const secondNote = await getLatestNote(sessionIdForVideo('switch00002'));
    expect(secondNote?.version).toBe(1);
    expect(env.runtime().state).toBe('SAVED');
  });

  it('freezes buffering and timestamps during ads, then resumes cleanly', async () => {
    const env = createEnv();
    const video = makeVideo('adVid000001', { title: 'Ad Supported Lesson' });
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await env.tick(2, true);

    await env.adStart();
    expect(env.runtime().state).toBe('AD_PAUSED');
    expect(env.runtime().isAd).toBe(true);
    expect(env.offscreen.state).toBe('paused');
    const before = env.runtime().chunkCount;

    // Content script suppresses real events during ads, but even stray ticks must not resume.
    await env.tick(2, true, { isAd: true });
    expect(env.runtime().state).toBe('AD_PAUSED');
    expect(env.runtime().chunkCount).toBe(before);
    // Fake recorder refuses chunks while paused.
    expect(await env.offscreen.emitChunk(2, 4)).toBeNull();

    await env.adEnd(2, true);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.runtime().isAd).toBe(false);
    expect(env.offscreen.state).toBe('recording');
    expect(env.offscreen.sessionId).toBe(sessionIdForVideo(video.videoId));

    await env.chunk(2, 4);
    await env.tick(4, true);
    await env.advance(PAUSE_DEBOUNCE_MS + 100);
    // No pause happened yet; generation must not be triggered by the ad.
    expect(await getNotesForSession(sessionIdForVideo(video.videoId))).toHaveLength(0);

    await pauseAndWaitForNote(env, 4);
    const note = await getLatestNote(sessionIdForVideo(video.videoId));
    expect(note?.version).toBe(1);
    expect(env.runtime().bufferedSeconds).toBe(4);
    expect(env.runtime().chunkCount).toBe(2);
  });

  it('supports manual frame capture, Generate Now while playing, Stop, Export and Clear Storage', async () => {
    const env = createEnv();
    const video = makeVideo('manual00001', { title: 'Manual Controls Demo', playlistId: 'PL_DEMO', playlistTitle: 'Demo Playlist', playlistIndex: 1 });
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await env.chunk(2, 4);
    await env.tick(4, true);

    const frameResult = await env.command<EngineSnapshot>({ target: 'background', type: 'CAPTURE_FRAME_NOW', tabId: TAB_ID });
    expect(frameResult.ok).toBe(true);
    const sessionId = sessionIdForVideo(video.videoId);
    const manualFrames = await getFramesForSession(sessionId);
    expect(manualFrames).toHaveLength(1);
    expect(manualFrames[0]?.triggerReason).toBe('manual');
    expect(manualFrames[0]?.timestamp).toBe(4);

    // Generate Now while playing: the note is drafted while capture restarts immediately.
    const generateResult = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(generateResult.ok).toBe(true);
    expect(env.runtime().state).toBe('LISTENING');
    await env.advance(20);
    await drainIo(10);
    expect(env.offscreen.state).toBe('recording');
    expect(env.runtime().latestNoteVersion).toBe(1);
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(2);

    // Pause with no new audio: debounce completes without creating a redundant version.
    await env.pause(4.5);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    await env.advance(PAUSE_DEBOUNCE_MS + 150);
    expect(env.runtime().state).toBe('SAVED');
    expect(await getNotesForSession(sessionId)).toHaveLength(1);

    // Export video as JSON and Markdown.
    const jsonExport = await env.command<{ filename: string; content: string }>({ target: 'background', type: 'EXPORT_VIDEO', sessionId, format: 'json' });
    expect(jsonExport.ok).toBe(true);
    if (jsonExport.ok) {
      const archive = JSON.parse(jsonExport.data.content) as { session: { videoId: string }; notes: unknown[]; chunks: Array<{ audioBase64: string }> };
      expect(archive.session.videoId).toBe(video.videoId);
      expect(archive.notes).toHaveLength(1);
      expect(archive.chunks.length).toBe(2);
      expect(archive.chunks[0]?.audioBase64.length).toBeGreaterThan(4);
      expect(jsonExport.data.filename).toMatch(/\.json$/);
    }
    const mdExport = await env.command<{ filename: string; content: string }>({ target: 'background', type: 'EXPORT_VIDEO', sessionId, format: 'markdown' });
    expect(mdExport.ok).toBe(true);
    if (mdExport.ok) {
      expect(mdExport.data.content).toContain('Manual Controls Demo');
      expect(mdExport.data.filename).toMatch(/\.md$/);
    }
    const playlistExport = await env.command<{ filename: string; content: string }>({ target: 'background', type: 'EXPORT_PLAYLIST', playlistId: 'PL_DEMO', format: 'json' });
    expect(playlistExport.ok).toBe(true);
    if (playlistExport.ok) {
      const archive = JSON.parse(playlistExport.data.content) as { playlist: { id: string }; videos: unknown[] };
      expect(archive.playlist.id).toBe('PL_DEMO');
      expect(archive.videos).toHaveLength(1);
    }

    // Generate Now with no new audio still drafts a fresh version.
    const regenerate = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(regenerate.ok).toBe(true);
    await env.advance(20);
    await drainIo(10);
    expect(env.runtime().latestNoteVersion).toBe(2);

    // Stop listening: detaches capture, stops the stream, and saves the session.
    const stopResult = await env.command<EngineSnapshot>({ target: 'background', type: 'STOP_LISTENING', tabId: TAB_ID });
    expect(stopResult.ok).toBe(true);
    await env.advance(20);
    await drainIo(10);
    expect(env.runtime().captureAttached).toBe(false);
    expect(env.runtime().state).toBe('SAVED');
    expect(env.offscreen.hasStream).toBe(false);
    expect(env.runtime().latestNoteVersion).toBe(2);

    // Clear Storage wipes data and returns to IDLE.
    const clearResult = await env.command<EngineSnapshot>({ target: 'background', type: 'CLEAR_STORAGE' });
    expect(clearResult.ok).toBe(true);
    expect(env.runtime().state).toBe('IDLE');
    expect(env.runtime().activeTabId).toBeNull();
    expect(env.runtime().chunkCount).toBe(0);
    const library = await getLibraryData();
    expect(library.playlists).toHaveLength(0);
    expect(library.standalone).toHaveLength(0);
    expect(await getNotesForSession(sessionId)).toHaveLength(0);
  });

  it('handles ARMED startup, no-audio Generate Now, TICK recovery, and ENDED-triggered generation', async () => {
    const env = createEnv();
    const video = makeVideo('armed000001', { title: 'Paused Start' });
    await startPaused(env, video);
    expect(env.runtime().state).toBe('ARMED');
    expect(env.runtime().captureAttached).toBe(true);
    expect(env.offscreen.hasStream).toBe(true);
    expect(env.offscreen.state).toBe('idle');

    // No audio yet: manual generation fails without leaving the state machine stuck.
    const emptyGen = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(emptyGen.ok).toBe(false);
    if (!emptyGen.ok) expect(emptyGen.code).toBe('NO_AUDIO_BUFFERED');
    expect(env.runtime().state).toBe('ARMED');

    // Manual frames work even while paused/armed.
    const frameRes = await env.command<EngineSnapshot>({ target: 'background', type: 'CAPTURE_FRAME_NOW', tabId: TAB_ID });
    expect(frameRes.ok).toBe(true);
    expect(await getFramesForSession(sessionIdForVideo(video.videoId))).toHaveLength(1);

    // A missed PLAY event is recovered from the playback tick.
    await env.tick(0, true);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.offscreen.state).toBe('recording');
    await env.chunk(0, 2);
    await env.chunk(2, 4);

    // ENDED triggers generation immediately, without waiting for the pause debounce.
    await env.ended(4);
    await env.advance(20);
    await drainIo(10);
    expect(env.runtime().state).toBe('SAVED');
    expect(env.runtime().latestNoteVersion).toBe(1);
    const note = await getLatestNote(sessionIdForVideo(video.videoId));
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(2);
    expect(env.runtime().bufferedSeconds).toBe(4);
  });

  it('rejects capture on non-web tabs and when the content script is unavailable', async () => {
    const env = createEnv();
    const h = g.__ambientHarness as HarnessGlobals;
    env.setTabState(null, 'chrome://extensions');
    const nonWeb = await env.command<EngineSnapshot>({ target: 'background', type: 'START_LISTENING', tabId: TAB_ID });
    expect(nonWeb.ok).toBe(false);
    if (!nonWeb.ok) {
      expect(nonWeb.code).toBe('NOT_YOUTUBE_TAB');
      expect(nonWeb.message).toContain('Open a video page in your browser');
    }
    expect(env.runtime().state).toBe('IDLE');
    expect(h.envState.executeScriptCalls).toBe(0);

    // YouTube tab where the observer is still unreachable even after (re)injection.
    env.setTabState(null, 'https://www.youtube.com/watch?v=missingCont');
    h.envState.contentInjected = false;
    const noContent = await env.command<EngineSnapshot>({ target: 'background', type: 'START_LISTENING', tabId: TAB_ID });
    expect(noContent.ok).toBe(false);
    if (!noContent.ok) expect(noContent.code).toBe('CONTENT_SCRIPT_UNAVAILABLE');
    expect(h.envState.executeScriptCalls).toBe(1);
    expect(env.runtime().state).toBe('IDLE');
  });

  it('samples ambient frames while playing (scene changes + ~18s cadence) and ranks saved frames at flush', async () => {
    const env = createEnv();
    const video = makeVideo('framesamp01', { title: 'Visual Sampling Lesson', duration: 60 });
    await startPlaying(env, video);
    const sessionId = sessionIdForVideo(video.videoId);

    // First scene-change frame at 00:02.
    await env.chunk(0, 2);
    await env.tick(2, true);
    await env.sceneChanged(2);
    let frames = await getFramesForSession(sessionId);
    expect(frames.map((frame) => [frame.timestamp, frame.triggerReason])).toEqual([[2, 'scene_change']]);

    // Play through 00:20; the tick at 20 is 18s after the last ambient frame,
    // so exactly one periodic frame is captured there.
    for (let t = 4; t <= 20; t += 2) {
      await env.chunk(t - 2, t);
      await env.tick(t, true);
    }
    frames = await getFramesForSession(sessionId);
    expect(frames.map((frame) => [frame.timestamp, frame.triggerReason])).toEqual([
      [2, 'scene_change'],
      [20, 'periodic'],
    ]);

    // Scene-change bursts inside the 5s min-gap are ignored (no frame spam).
    await env.sceneChanged(20.5);
    await env.sceneChanged(21);
    frames = await getFramesForSession(sessionId);
    expect(frames).toHaveLength(2);

    // Pause at 00:20 and draft: the engine must reuse/rank saved frames instead
    // of grabbing whatever is on screen at flush time.
    await env.pause(20);
    await env.advance(PAUSE_DEBOUNCE_MS + 150);
    await env.advance(60);
    await drainIo(80);
    await env.advance(30);
    await drainIo(80);

    expect(env.runtime().state).toBe('SAVED');
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(10);
    expect(note?.frameIds.length).toBeGreaterThanOrEqual(1);
    expect(note?.frameIds.length).toBeLessThanOrEqual(2);
    const frameIds = new Set(frames.map((frame) => frame.id));
    for (const frameId of note?.frameIds ?? []) expect(frameIds.has(frameId)).toBe(true);
    expect(note?.contentMarkdown).toContain('Visual Snapshots');
    expect(note?.contentMarkdown).toContain('Mock OCR');
    // The flush itself added no frames.
    expect(await getFramesForSession(sessionId)).toHaveLength(2);
  });

  it('finishes the note on tab close and still analyzes ambient frames saved before the tab disappeared', async () => {
    const env = createEnv();
    const video = makeVideo('tabclose001', { title: 'Closing Tab Lesson' });
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await env.tick(2, true);
    await env.sceneChanged(2);
    const sessionId = sessionIdForVideo(video.videoId);
    const savedFrames = await getFramesForSession(sessionId);
    expect(savedFrames).toHaveLength(1);
    expect(savedFrames[0]?.triggerReason).toBe('scene_change');
    expect(savedFrames[0]?.timestamp).toBe(2);
    await env.chunk(2, 4);

    await env.engine.handleTabRemoved(TAB_ID);
    await env.advance(20);
    await drainIo(10);
    expect(env.runtime().state).toBe('IDLE');
    expect(env.runtime().activeTabId).toBeNull();
    expect(env.offscreen.hasStream).toBe(false);
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    // No new frame could be grabbed after the close, but the frame saved while
    // watching was ranked against the transcript and analyzed for this draft.
    expect(note?.frameIds).toEqual([savedFrames[0]?.id]);
    expect(note?.contentMarkdown).toContain('Visual Snapshots');
    expect(note?.contentMarkdown).toContain('Mock OCR');
    const library = await getLibraryData();
    expect(library.standalone.map((s) => s.videoId)).toContain(video.videoId);
  });

  it('queues a follow-up draft when playback resumes, buffers, and pauses while a generation is still running', async () => {
    const gate = (() => {
      let resolve!: () => void;
      const promise = new Promise<void>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    })();
    const mocks = createAdapters();
    const adapters: AdapterRegistry = {
      ...mocks,
      synthesizer: {
        provider: 'gated-synthesizer',
        async synthesize(input) {
          await gate.promise;
          return mocks.synthesizer.synthesize(input);
        },
      },
    };
    const env = createEnv(adapters);
    const video = makeVideo('inflight001', { title: 'In-Flight Generation Lesson' });
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await env.chunk(2, 4);
    await env.tick(4, true);

    const gen = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(gen.ok).toBe(true);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.offscreen.state).toBe('recording'); // buffering continues while adapters run

    // New audio arrives in a second recorder run during generation #1.
    await env.chunk(4, 6);
    await env.tick(6, true);
    await env.pause(6);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    expect(env.offscreen.state).toBe('paused');

    // Debounce elapses while generation #1 is still gated.
    await env.advance(PAUSE_DEBOUNCE_MS + 150);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    expect((await getNotesForSession(sessionIdForVideo(video.videoId))).length).toBe(0);

    // Release the adapter; #1 saves its snapshot, then the queued follow-up drafts all buffered chunks.
    gate.resolve();
    await env.advance(20);
    await drainIo(120);
    await env.advance(20);
    await drainIo(120);

    expect(env.runtime().state).toBe('SAVED');
    expect(env.runtime().latestNoteVersion).toBe(2);
    const notes = await getNotesForSession(sessionIdForVideo(video.videoId));
    expect(notes.map((n) => n.version)).toEqual([2, 1]);
    expect(notes[0]?.chunkCount).toBe(3);
    expect(notes[1]?.chunkCount).toBe(2);
    expect(notes[0]?.contentMarkdown).toContain('In-Flight Generation Lesson');
  });

  it('drafts remaining chunks after Stop is pressed while a manual generation is still in flight', async () => {
    const gate = (() => {
      let resolve!: () => void;
      const promise = new Promise<void>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    })();
    const mocks = createAdapters();
    const adapters: AdapterRegistry = {
      ...mocks,
      synthesizer: {
        provider: 'gated-synthesizer',
        async synthesize(input) {
          await gate.promise;
          return mocks.synthesizer.synthesize(input);
        },
      },
    };
    const env = createEnv(adapters);
    const video = makeVideo('stopinflt01', { title: 'Stop During Generation' });
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await env.tick(2, true);

    const gen = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(gen.ok).toBe(true);
    await env.chunk(2, 4); // arrives after generation #1 snapshot

    const stop = await env.command<EngineSnapshot>({ target: 'background', type: 'STOP_LISTENING', tabId: TAB_ID });
    expect(stop.ok).toBe(true);
    expect(env.runtime().captureAttached).toBe(false);
    expect(env.runtime().state).toBe('GENERATING');
    expect(env.offscreen.hasStream).toBe(false);

    gate.resolve();
    await env.advance(20);
    await drainIo(120);
    await env.advance(20);
    await drainIo(120);

    expect(env.runtime().state).toBe('SAVED');
    expect(env.runtime().captureAttached).toBe(false);
    expect(env.runtime().latestNoteVersion).toBe(2);
    const notes = await getNotesForSession(sessionIdForVideo(video.videoId));
    expect(notes.map((n) => n.version)).toEqual([2, 1]);
    expect(notes[0]?.chunkCount).toBe(2);
    expect(notes[1]?.chunkCount).toBe(1);
    expect(env.offscreen.hasStream).toBe(false);
  });

  it('restores an active capture after a simulated service-worker wake and still fires the persisted debounce', async () => {
    const first = createEnv();
    const video = makeVideo('restore0001', { title: 'Worker Wake Lesson' });
    await startPlaying(first, video);
    await first.chunk(0, 2);
    await first.chunk(2, 4);
    await first.tick(4, true);
    await first.pause(4);
    expect(first.runtime().state).toBe('PAUSED_BUFFERING');
    expect(first.runtime().pauseDeadline).not.toBeNull();
    await drainIo(30); // let the runtime snapshot reach chrome.storage.session

    // Simulate the worker dying: drop its timers, then boot a brand-new Engine
    // against the same session storage and the still-alive offscreen recorder.
    vi.clearAllTimers();
    const second = createTestEngine();
    first.engine = second;
    (g.__ambientHarness as HarnessGlobals).envState.engine = second;
    await second.init();
    await drainIo(20);

    const restored = first.runtime();
    expect(restored.state).toBe('PAUSED_BUFFERING');
    expect(restored.captureAttached).toBe(true);
    expect(restored.activeTabId).toBe(TAB_ID);
    expect(restored.sessionId).toBe(sessionIdForVideo(video.videoId));
    expect(restored.chunkCount).toBe(2);
    expect(restored.pauseDeadline).not.toBeNull();

    await first.advance(PAUSE_DEBOUNCE_MS + 250);
    await first.advance(50);
    await drainIo(80);
    expect(first.runtime().state).toBe('SAVED');
    expect(first.runtime().latestNoteVersion).toBe(1);
    const note = await getLatestNote(sessionIdForVideo(video.videoId));
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(2);
  });

  it('recovers buffered audio into a draft note when capture was interrupted during worker sleep', async () => {
    const first = createEnv();
    const video = makeVideo('restore0002', { title: 'Interrupted Capture Lesson' });
    await startPlaying(first, video);
    await first.chunk(0, 2);
    await first.chunk(2, 4);
    await first.tick(4, true);
    await drainIo(30); // persist runtime snapshot

    // Worker dies and the tab/offscreen stream is gone by the time it wakes.
    vi.clearAllTimers();
    (g.__ambientHarness as HarnessGlobals).offscreen.reset();
    (g.__ambientHarness as HarnessGlobals).exists.value = false;
    const second = createTestEngine();
    first.engine = second;
    (g.__ambientHarness as HarnessGlobals).envState.engine = second;
    await second.init();
    await drainIo(20);
    await first.advance(20);
    await drainIo(120);
    await first.advance(20);
    await drainIo(120);

    const runtime = first.runtime();
    expect(runtime.captureAttached).toBe(false);
    expect(runtime.state).toBe('SAVED');
    expect(runtime.lastError).toBeNull(); // a successful recovery draft clears the interruption notice
    expect(runtime.noteCount).toBe(1);
    expect(runtime.latestNoteVersion).toBe(1);
    const note = await getLatestNote(sessionIdForVideo(video.videoId));
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(2);
    expect(note?.frameIds).toHaveLength(0); // no tab to grab a frame from
    expect(note?.contentMarkdown).toContain('Interrupted Capture Lesson');
  });

  it('detaches and drafts when the tab URL changes away from a video page', async () => {
    const env = createEnv();
    const video = makeVideo('urlleave001', { title: 'Leaving the Video Page' });
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await env.tick(2, true);

    await env.engine.handleTabUrlChanged(TAB_ID, 'https://www.youtube.com/feed/subscriptions');
    await env.advance(20);
    await drainIo(80);
    await env.advance(20);
    await drainIo(80);

    expect(env.runtime().captureAttached).toBe(false);
    expect(env.runtime().state).toBe('SAVED');
    expect(env.offscreen.hasStream).toBe(false);
    const note = await getLatestNote(sessionIdForVideo(video.videoId));
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(1);
    // A second URL event while detached must be ignored (no duplicate note).
    await env.engine.handleTabUrlChanged(TAB_ID, 'https://www.youtube.com/');
    await env.advance(20);
    await drainIo(40);
    expect(await getNotesForSession(sessionIdForVideo(video.videoId))).toHaveLength(1);
  });

  it('hides sub-threshold sessions: pause produces no note, chunks stay dirty, and crossing the threshold drafts v1', async () => {
    const env = createEnv(undefined, 20);
    const video = makeVideo('shortPause01', { title: 'Short Casual Pause' });
    const sessionId = sessionIdForVideo(video.videoId);
    await startPlaying(env, video);
    await env.chunk(0, 2);
    await env.chunk(2, 4);
    await env.chunk(4, 6);
    await env.tick(6, true);

    await env.pause(6);
    expect(env.runtime().state).toBe('PAUSED_BUFFERING');
    await env.advance(PAUSE_DEBOUNCE_MS + 200);
    await env.advance(50);
    await drainIo(60);

    expect(env.runtime().state).toBe('SAVED');
    expect(env.runtime().chunkCount).toBe(3);
    expect(env.runtime().bufferedSeconds).toBe(6);
    expect(env.runtime().dirtyChunks).toBe(true);
    expect(await getNotesForSession(sessionId)).toHaveLength(0);
    // The session is kept in IndexedDB but the side panel library hides it.
    expect((await getLibraryData()).standalone.map((s) => s.videoId)).toEqual([video.videoId]);
    const hiddenLibrary = await env.command<LibraryData>({ target: 'background', type: 'GET_LIBRARY' });
    expect(hiddenLibrary.ok).toBe(true);
    if (hiddenLibrary.ok) {
      expect(hiddenLibrary.data.standalone).toHaveLength(0);
      expect(hiddenLibrary.data.playlists).toHaveLength(0);
    }

    // Returning to the video later resumes the same session and keeps buffering.
    await env.play(6);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.runtime().sessionId).toBe(sessionId);
    expect(env.runtime().chunkCount).toBe(3);
    for (let t = 8; t <= 24; t += 2) {
      await env.chunk(t - 2, t);
      await env.tick(t, true);
    }
    expect(env.runtime().bufferedSeconds).toBe(24);
    expect(await getNotesForSession(sessionId)).toHaveLength(0);

    await pauseAndWaitForNote(env, 24);
    expect(env.runtime().state).toBe('SAVED');
    expect(env.runtime().latestNoteVersion).toBe(1);
    expect(env.runtime().dirtyChunks).toBe(false);
    const note = await getLatestNote(sessionId);
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(12);

    const visibleLibrary = await env.command<LibraryData>({ target: 'background', type: 'GET_LIBRARY' });
    expect(visibleLibrary.ok).toBe(true);
    if (visibleLibrary.ok) {
      expect(visibleLibrary.data.standalone.map((s) => s.videoId)).toEqual([video.videoId]);
      expect(visibleLibrary.data.standalone[0]?.noteCount).toBe(1);
    }
  });

  it('skips ENDED/STOP drafts below threshold, keeps the sessions stored, and lets GENERATE_NOW bypass the threshold', async () => {
    const env = createEnv(undefined, 20);

    // ENDED under threshold: no note, SAVED, dirty retained.
    const endedVideo = makeVideo('shortEnded01', { title: 'Ended Too Soon', playlistId: 'PL_SHORT', playlistTitle: 'Shorts Playlist', playlistIndex: 1 });
    await startPlaying(env, endedVideo);
    await env.chunk(0, 2);
    await env.chunk(2, 4);
    await env.tick(4, true);
    await env.ended(4);
    await env.advance(20);
    await drainIo(60);
    expect(env.runtime().state).toBe('SAVED');
    expect(env.runtime().dirtyChunks).toBe(true);
    expect(await getNotesForSession(sessionIdForVideo(endedVideo.videoId))).toHaveLength(0);

    // Switching videos while the previous one is hidden does not draft it either.
    const stopVideo = makeVideo('shortStop001', { title: 'Stop Too Soon' });
    await env.videoLoaded(stopVideo, { currentTime: 0, isPlaying: true });
    expect(env.runtime().state).toBe('LISTENING');
    await env.advance(20);
    await drainIo(60);
    expect(await getNotesForSession(sessionIdForVideo(endedVideo.videoId))).toHaveLength(0);

    // STOP under threshold: no note, SAVED, dirty retained.
    await env.chunk(0, 2);
    await env.chunk(2, 4);
    await env.tick(4, true);
    const stop = await env.command<EngineSnapshot>({ target: 'background', type: 'STOP_LISTENING', tabId: TAB_ID });
    expect(stop.ok).toBe(true);
    await env.advance(20);
    await drainIo(60);
    expect(env.runtime().state).toBe('SAVED');
    expect(env.runtime().captureAttached).toBe(false);
    expect(env.runtime().chunkCount).toBe(2);
    expect(env.runtime().dirtyChunks).toBe(true);
    expect(await getNotesForSession(sessionIdForVideo(stopVideo.videoId))).toHaveLength(0);

    // Raw library keeps both hidden sessions, including the playlist's raw videoIds.
    const raw = await getLibraryData();
    expect(raw.standalone.map((s) => s.videoId)).toEqual([stopVideo.videoId]);
    expect(raw.playlists).toHaveLength(1);
    expect(raw.playlists[0]?.playlist.videoIds).toContain(endedVideo.videoId);
    expect(await env.command<LibraryData>({ target: 'background', type: 'GET_LIBRARY' })).toMatchObject({
      ok: true,
      data: { playlists: [], standalone: [] },
    });

    // GENERATE_NOW explicitly bypasses the threshold on a 4s session.
    const forcedVideo = makeVideo('shortForce01', { title: 'Force Draft Short' });
    await startPlaying(env, forcedVideo);
    const forcedSessionId = sessionIdForVideo(forcedVideo.videoId);
    await env.chunk(0, 2);
    await env.chunk(2, 4);
    await env.tick(4, true);
    const gen = await env.command<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId: TAB_ID });
    expect(gen.ok).toBe(true);
    await env.advance(20);
    await drainIo(120);
    await env.advance(20);
    await drainIo(120);
    const forcedNote = await getLatestNote(forcedSessionId);
    expect(forcedNote?.version).toBe(1);
    expect(forcedNote?.chunkCount).toBe(2);
    expect(env.runtime().latestNoteVersion).toBe(1);
    const visibleAfterForce = await env.command<LibraryData>({ target: 'background', type: 'GET_LIBRARY' });
    expect(visibleAfterForce.ok).toBe(true);
    if (visibleAfterForce.ok) {
      expect(visibleAfterForce.data.standalone.map((s) => s.videoId)).toEqual([forcedVideo.videoId]);
      expect(visibleAfterForce.data.playlists).toHaveLength(0);
    }
  });

  it('starts listening on a generic video page, injecting the content observer on demand, and stores it as a standalone session', async () => {
    const env = createEnv();
    const h = g.__ambientHarness as HarnessGlobals;
    const video = makeGenericVideo('web_abc123');
    env.setTabState(snapshotFor(video, { isPlaying: true, currentTime: 0 }), video.url);
    h.envState.contentInjected = false;

    const started = await env.command<EngineSnapshot>({ target: 'background', type: 'START_LISTENING', tabId: TAB_ID });
    expect(started.ok).toBe(true);
    expect(h.envState.executeScriptCalls).toBe(1);
    expect(h.envState.lastExecuteScriptDetails).toEqual({ target: { tabId: TAB_ID }, files: ['content.js'] });
    expect(h.envState.contentInjected).toBe(true);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.runtime().captureAttached).toBe(true);
    expect(env.runtime().video?.videoId).toBe('web_abc123');
    expect(env.runtime().video?.sourceType).toBe('generic');
    expect(env.runtime().playlistTitle).toBeNull();
    expect(env.offscreen.sessionId).toBe(sessionIdForVideo('web_abc123'));

    const sessionId = sessionIdForVideo('web_abc123');
    expect(sessionId).toBe('session_web_abc123');

    await env.chunk(0, 2);
    // The observer also emits VIDEO_LOADED when it starts observing; a duplicate id is a metadata refresh.
    await env.content({
      type: 'VIDEO_LOADED',
      at: Date.now(),
      url: video.url,
      videoId: video.videoId,
      video,
      currentTime: 0,
      duration: video.duration,
      isPlaying: true,
      isAd: false,
      playbackRate: 1,
    });
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.runtime().captureAttached).toBe(true);
    expect(h.envState.executeScriptCalls).toBe(1);

    await env.tick(2, true);
    await env.chunk(2, 4);
    await env.tick(4, true);
    await pauseAndWaitForNote(env, 4);
    expect(env.runtime().state).toBe('SAVED');
    expect(env.runtime().latestNoteVersion).toBe(1);

    const note = await getLatestNote(sessionId);
    expect(note).not.toBeNull();
    expect(note?.version).toBe(1);
    expect(note?.chunkCount).toBe(2);

    const session = await getSession(sessionId);
    expect(session).not.toBeNull();
    expect(session?.videoId).toBe('web_abc123');
    expect(session?.sourceType).toBe('generic');
    expect(session?.playlistId).toBeNull();
    expect(session?.title).toBe('Generic Lesson One');
    expect(session?.channel).toBe('course.example');

    const library = await getLibraryData();
    expect(library.playlists).toHaveLength(0);
    expect(library.standalone.map((s) => s.videoId)).toEqual(['web_abc123']);
    expect(library.standalone[0]?.sourceType).toBe('generic');
  });

  it('does not inject again when the content observer is already available on a generic tab', async () => {
    const env = createEnv();
    const h = g.__ambientHarness as HarnessGlobals;
    const video = makeGenericVideo('web_def456', { url: 'https://course.example/lesson/2', title: 'Already Ready' });
    env.setTabState(snapshotFor(video, { isPlaying: true, currentTime: 0 }), video.url);
    expect(h.envState.contentInjected).toBe(true);

    const started = await env.command<EngineSnapshot>({ target: 'background', type: 'START_LISTENING', tabId: TAB_ID });
    expect(started.ok).toBe(true);
    expect(h.envState.executeScriptCalls).toBe(0);
    expect(env.runtime().state).toBe('LISTENING');
    expect(env.runtime().video?.videoId).toBe('web_def456');
    expect(env.offscreen.sessionId).toBe(sessionIdForVideo('web_def456'));
  });

  it('fails with CONTENT_SCRIPT_UNAVAILABLE when the content observer cannot be injected', async () => {
    const env = createEnv();
    const h = g.__ambientHarness as HarnessGlobals;
    const video = makeGenericVideo('web_ghi789', { url: 'https://course.example/lesson/3' });
    env.setTabState(snapshotFor(video), video.url);
    h.envState.contentInjected = false;
    h.envState.executeScriptError = 'Cannot access contents of the page. Extension manifest must request permission.';

    const result = await env.command<EngineSnapshot>({ target: 'background', type: 'START_LISTENING', tabId: TAB_ID });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('CONTENT_SCRIPT_UNAVAILABLE');
      expect(result.message).toContain('Benchmate could not access this tab');
    }
    expect(h.envState.executeScriptCalls).toBe(1);
    expect(env.runtime().state).toBe('IDLE');
    expect(env.runtime().captureAttached).toBe(false);
  });

  it('falls back to captureVisibleTab for frames on generic pages when content-script capture fails', async () => {
    const env = createEnv();
    const h = g.__ambientHarness as HarnessGlobals;
    const video = makeGenericVideo('web_frame001', { url: 'https://course.example/lesson/1', duration: 120 });
    await startPlaying(env, video);
    await env.tick(2, true);
    h.envState.frameMode = 'fail';
    h.envState.visibleTabDataUrl = tinyJpegDataUrl(640, 360);

    const result = await env.command<EngineSnapshot>({ target: 'background', type: 'CAPTURE_FRAME_NOW', tabId: TAB_ID });
    expect(result.ok).toBe(true);
    expect(h.envState.captureVisibleTabCalls).toBe(1);

    const sessionId = sessionIdForVideo('web_frame001');
    const frames = await getFramesForSession(sessionId);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.width).toBe(640);
    expect(frames[0]?.height).toBe(360);
    expect(frames[0]?.mimeType).toBe('image/jpeg');
    expect(frames[0]?.dataUrl).toBe(h.envState.visibleTabDataUrl);
    expect(frames[0]?.sizeBytes).toBeGreaterThan(0);
    expect(frames[0]?.timestamp).toBe(2);
    expect(frames[0]?.triggerReason).toBe('manual');

    // A failing visible-tab capture simply fails the command, without throwing.
    h.envState.visibleTabDataUrl = null;
    const failed = await env.command<EngineSnapshot>({ target: 'background', type: 'CAPTURE_FRAME_NOW', tabId: TAB_ID });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.code).toBe('CAPTURE_FAILED');
    expect(h.envState.captureVisibleTabCalls).toBe(2);
    expect(await getFramesForSession(sessionId)).toHaveLength(1);
  });

  it('never uses the visible-tab fallback on YouTube tabs', async () => {
    const env = createEnv();
    const h = g.__ambientHarness as HarnessGlobals;
    const video = makeVideo('ytframe0001', { title: 'YouTube Frame Test' });
    await startPlaying(env, video);
    h.envState.frameMode = 'fail';
    h.envState.visibleTabDataUrl = tinyJpegDataUrl(640, 360);

    const result = await env.command<EngineSnapshot>({ target: 'background', type: 'CAPTURE_FRAME_NOW', tabId: TAB_ID });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('CAPTURE_FAILED');
    expect(h.envState.captureVisibleTabCalls).toBe(0);
    expect(await getFramesForSession(sessionIdForVideo('ytframe0001'))).toHaveLength(0);
  });

});
