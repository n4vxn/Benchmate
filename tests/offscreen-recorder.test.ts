import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioCaptureController } from '../src/offscreen/audio-recorder';
import { clearAllData, getChunksForSession } from '../src/storage/repository';
import type { OffscreenEvent } from '../src/shared/types';

class FakeTrack {
  readyState = 'live';
  private listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, listener: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  stop(): void {
    this.readyState = 'ended';
  }
}

class FakeStream {
  track = new FakeTrack();
  getAudioTracks(): FakeTrack[] {
    return [this.track];
  }
  getTracks(): FakeTrack[] {
    return [this.track];
  }
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static stopDelayMs = 5;
  static holdStops = false;
  static pendingStops: Array<() => void> = [];
  static isTypeSupported(): boolean {
    return true;
  }
  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(_stream: unknown, _options?: unknown) {
    FakeMediaRecorder.instances.push(this);
  }
  start(): void {
    this.state = 'recording';
  }
  pause(): void {
    if (this.state === 'recording') this.state = 'paused';
  }
  resume(): void {
    if (this.state === 'paused') this.state = 'recording';
  }
  stop(): void {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    const fire = () => {
      this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' }) });
      this.onstop?.();
    };
    if (FakeMediaRecorder.holdStops) {
      FakeMediaRecorder.pendingStops.push(fire);
    } else {
      // Emulate async dataavailable + stop events.
      setTimeout(fire, FakeMediaRecorder.stopDelayMs);
    }
  }
  static releaseNextStop(): void {
    const next = FakeMediaRecorder.pendingStops.shift();
    if (next) next();
  }
  static releaseAllStops(): void {
    const pending = FakeMediaRecorder.pendingStops.splice(0);
    for (const fire of pending) fire();
  }
}

function installGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = globalThis;
  g.MediaRecorder = FakeMediaRecorder;
  Object.defineProperty(g, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => new FakeStream(),
      },
    },
  });
  class FakeAudioContext {
    state = 'running';
    destination = {};
    async resume(): Promise<void> {}
    createMediaStreamSource(): { connect: () => void; disconnect: () => void } {
      return { connect: () => undefined, disconnect: () => undefined };
    }
    async close(): Promise<void> {}
  }
  g.AudioContext = FakeAudioContext;
}

function startInput(sessionId: string, timesliceMs = 5000) {
  return {
    streamId: 'stream',
    sessionId,
    clock: { videoTime: 0, duration: 120, isPlaying: true, playbackRate: 1, syncedAtWall: Date.now() },
    startRecording: true,
    timesliceMs,
  };
}

describe('AudioCaptureController early stop', () => {
  beforeEach(async () => {
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.stopDelayMs = 5;
    FakeMediaRecorder.holdStops = false;
    FakeMediaRecorder.pendingStops = [];
    installGlobals();
    await clearAllData();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('persists and emits the final chunk when stopped before the first rotation', async () => {
    const events: OffscreenEvent[] = [];
    const controller = new AudioCaptureController((event) => {
      events.push(event);
    });
    const started = await controller.startCapture(startInput('session-early'));
    expect(started.recording).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 50));
    const stopped = await controller.stopCapture();
    expect(stopped.stopped).toBe(true);
    expect(stopped.chunksInRun).toBe(1);

    const chunks = await getChunksForSession('session-early');
    expect(chunks).toHaveLength(1);
    expect(events.some((event) => event.type === 'AUDIO_CHUNK_STORED')).toBe(true);
  });

  it('persists the final partial chunk after a rotation', async () => {
    const events: OffscreenEvent[] = [];
    const controller = new AudioCaptureController((event) => {
      events.push(event);
    });
    await controller.startCapture(startInput('session-rot', 250));

    // Wait for at least one rotation to occur.
    await new Promise((resolve) => setTimeout(resolve, 320));
    const stopped = await controller.stopCapture();
    expect(stopped.stopped).toBe(true);

    const chunks = await getChunksForSession('session-rot');
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(stopped.chunksInRun).toBe(chunks.length);
    expect(events.filter((event) => event.type === 'AUDIO_CHUNK_STORED')).toHaveLength(chunks.length);
  });

  it('waits for an in-flight rotation stop event and persists its final chunk', async () => {
    FakeMediaRecorder.holdStops = true;
    const events: OffscreenEvent[] = [];
    const controller = new AudioCaptureController((event) => {
      events.push(event);
    });
    await controller.startCapture(startInput('session-race', 250));

    // Wait until the rotation timer has called stop() on the first recorder.
    await vi.waitFor(() => {
      expect(FakeMediaRecorder.pendingStops.length).toBe(1);
    });
    expect(FakeMediaRecorder.instances[0]?.state).toBe('inactive');

    // Stop while the rotation's onstop event is still pending.
    const stopPromise = controller.stopCapture();
    // Let stopCapture reach the inactive-recorder wait before releasing onstop.
    await new Promise((resolve) => setTimeout(resolve, 10));
    FakeMediaRecorder.releaseAllStops();
    const stopped = await stopPromise;

    expect(stopped.stopped).toBe(true);
    expect(stopped.chunksInRun).toBe(1);
    const chunks = await getChunksForSession('session-race');
    expect(chunks).toHaveLength(1);
    expect(events.filter((event) => event.type === 'AUDIO_CHUNK_STORED')).toHaveLength(1);
  });

  it('does not finalize before a delayed onstop event delivers the final chunk', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    FakeMediaRecorder.holdStops = true;
    const events: OffscreenEvent[] = [];
    const controller = new AudioCaptureController((event) => {
      events.push(event);
    });
    await controller.startCapture(startInput('session-delayed', 250));

    // Wait until the rotation timer has stopped the first recorder, leaving
    // its onstop event pending.
    await vi.advanceTimersByTimeAsync(260);
    expect(FakeMediaRecorder.pendingStops.length).toBe(1);
    expect(FakeMediaRecorder.instances[0]?.state).toBe('inactive');

    let resolved = false;
    const stopPromise = controller.stopCapture().then((data) => {
      resolved = true;
      return data;
    });
    // Advance past the old 1500ms fallback; the final chunk is still pending.
    await vi.advanceTimersByTimeAsync(2000);
    expect(resolved).toBe(false);
    expect(await getChunksForSession('session-delayed')).toHaveLength(0);

    FakeMediaRecorder.releaseAllStops();
    const stopped = await stopPromise;
    expect(stopped.stopped).toBe(true);
    expect(stopped.chunksInRun).toBe(1);
    const chunks = await getChunksForSession('session-delayed');
    expect(chunks).toHaveLength(1);
    expect(events.filter((event) => event.type === 'AUDIO_CHUNK_STORED')).toHaveLength(1);
  });

  it('waits for AUDIO_CHUNK_STORED delivery before resolving stop', async () => {
    let releaseEvent!: () => void;
    const eventGate = new Promise<void>((resolve) => {
      releaseEvent = resolve;
    });
    const events: OffscreenEvent[] = [];
    const controller = new AudioCaptureController(async (event) => {
      await eventGate;
      events.push(event);
    });
    await controller.startCapture(startInput('session-event'));

    let resolved = false;
    const stopPromise = controller.stopCapture().then((data) => {
      resolved = true;
      return data;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(resolved).toBe(false);

    releaseEvent();
    const stopped = await stopPromise;
    expect(stopped.stopped).toBe(true);
    expect(events.some((event) => event.type === 'AUDIO_CHUNK_STORED')).toBe(true);
  });
});
