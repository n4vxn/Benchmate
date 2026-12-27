import { AUDIO_TIMESLICE_MS, PREFERRED_AUDIO_MIME_TYPES } from '../shared/constants';
import { clamp } from '../shared/format';
import { chunkIdFor, randomId } from '../shared/ids';
import type {
  AudioChunkRecord,
  AudioChunkSummary,
  OffscreenEvent,
  OffscreenPingData,
  OffscreenStartData,
  OffscreenStopData,
  RecorderClock,
} from '../shared/types';
import { storeAudioChunk } from '../storage/repository';

type EventSink = (event: OffscreenEvent) => void | Promise<unknown>;

/**
 * Safety net for a recorder that is already inactive but whose `onstop` event
 * never arrives. Kept long so a slow encoder flush still delivers its final
 * `dataavailable` chunk before the run is finalized.
 */
const STOP_EVENT_FALLBACK_MS = 10_000;

type StopReason = 'command' | 'track_ended' | 'error';

interface RecorderRun {
  runId: string;
  sessionId: string;
  seq: number;
  chunksInRun: number;
  /** Video second where the next chunk starts. */
  pendingStartTime: number;
  writes: Promise<void>[];
  stopReason: StopReason;
  stopPromise: Promise<OffscreenStopData>;
  resolveStop: (data: OffscreenStopData) => void;
  finalized: boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function roundSeconds(value: number): number {
  return Math.round(value * 100) / 100;
}

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  for (const candidate of PREFERRED_AUDIO_MIME_TYPES) {
    try {
      if (MediaRecorder.isTypeSupported(candidate)) return candidate;
    } catch {
      // keep trying
    }
  }
  return '';
}

/**
 * Owns the captured tab MediaStream, the AudioContext pass-through and the
 * chunked MediaRecorder. Raw audio chunks are written straight to IndexedDB
 * (Blobs cannot cross chrome.runtime messaging) while lightweight metadata is
 * announced to the background service worker.
 */
export class AudioCaptureController {
  private readonly emitEvent: EventSink;

  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private trackAbort: AbortController | null = null;
  private trackEndedHandled = false;

  private recorder: MediaRecorder | null = null;
  private rotateTimer: number | null = null;
  private rotating = false;
  private pausedByCommand = false;
  private activeRun: RecorderRun | null = null;
  private sessionId: string | null = null;
  private clock: RecorderClock = {
    videoTime: 0,
    duration: 0,
    isPlaying: false,
    playbackRate: 1,
    syncedAtWall: Date.now(),
  };
  private timesliceMs = AUDIO_TIMESLICE_MS;
  private mimeType = '';
  /** Serialises capture setup/teardown so rapid commands cannot interleave. */
  private operationQueue: Promise<unknown> = Promise.resolve();

  constructor(emitEvent: EventSink) {
    this.emitEvent = emitEvent;
  }

  /* ------------------------------ Public API ----------------------------- */

  ping(): OffscreenPingData {
    const recorderState = this.recorder?.state ?? 'inactive';
    return {
      alive: true,
      hasStream: this.stream !== null,
      recording: recorderState === 'recording',
      paused: recorderState === 'paused',
      sessionId: this.sessionId,
      runId: this.activeRun?.runId ?? null,
      sequence: this.activeRun?.seq ?? 0,
    };
  }

  startCapture(input: {
    streamId: string;
    sessionId: string;
    clock: RecorderClock;
    startRecording: boolean;
    timesliceMs?: number;
  }): Promise<OffscreenStartData> {
    return this.enqueue(() => this.doStartCapture(input));
  }

  stopCapture(): Promise<OffscreenStopData> {
    return this.enqueue(() => this.doStopCapture());
  }

  startRecording(sessionId: string, clock: RecorderClock): Promise<OffscreenStartData> {
    return this.enqueue(async () => {
      if (!this.stream) throw new Error('No captured media stream is available. Start capture first.');

      // Never reuse a run that belongs to another session or a recorder that
      // has already stopped: finalize the old run first so its last chunk is
      // committed under the old session id before the new one begins.
      if (this.activeRun && (this.activeRun.sessionId !== sessionId || !this.recorder || this.recorder.state === 'inactive')) {
        await this.stopActiveRecorder('command');
      }

      this.clock = clock;
      this.sessionId = sessionId;
      if (this.activeRun && this.recorder && this.recorder.state !== 'inactive') {
        // Idempotent "ensure recording" command: if a pause left the recorder
        // paused, resume it; if already recording, report the active run.
        if (this.recorder.state === 'paused') {
          this.pausedByCommand = false;
          try {
            this.recorder.resume();
          } catch (error) {
            this.emitError(`Could not resume recorder: ${errorMessage(error)}`, false);
          }
          this.scheduleRotation(this.activeRun);
        }
        return {
          started: true,
          sessionId,
          runId: this.activeRun.runId,
          recording: this.recorder.state === 'recording',
        };
      }
      const run = this.startNewRecorder(sessionId);
      return { started: true, sessionId, runId: run.runId, recording: true };
    });
  }

  stopRecording(): Promise<OffscreenStopData> {
    return this.enqueue(() => this.stopActiveRecorder('command'));
  }

  pauseRecording(): Promise<OffscreenStartData> {
    return this.enqueue(async () => {
      const rec = this.recorder;
      this.pausedByCommand = true;
      this.clearRotationTimer();
      if (rec && rec.state === 'recording') {
        try {
          rec.pause();
        } catch (error) {
          this.emitError(`Could not pause recorder: ${errorMessage(error)}`, false);
        }
      }
      return this.recorderData();
    });
  }

  resumeRecording(): Promise<OffscreenStartData> {
    return this.enqueue(async () => {
      const rec = this.recorder;
      if (rec && rec.state === 'paused') {
        try {
          rec.resume();
        } catch (error) {
          this.emitError(`Could not resume recorder: ${errorMessage(error)}`, false);
        }
      }
      return this.recorderData();
    });
  }

  syncClock(clock: RecorderClock): Promise<{ ok: true }> {
    // Deliberately synchronous state update: clock syncs arrive several times per
    // second and must never queue behind chunk writes or recorder transitions.
    this.clock = clock;
    return Promise.resolve({ ok: true });
  }

  /* --------------------------- Capture lifecycle -------------------------- */

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operationQueue.then(operation, operation);
    // Keep the chain alive even when an operation fails.
    this.operationQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async doStartCapture(input: {
    streamId: string;
    sessionId: string;
    clock: RecorderClock;
    startRecording: boolean;
    timesliceMs?: number;
  }): Promise<OffscreenStartData> {
    if (this.stream || this.audioContext) await this.doStopCapture();

    this.clock = input.clock;
    this.sessionId = input.sessionId;
    this.timesliceMs = input.timesliceMs && input.timesliceMs >= 250 ? input.timesliceMs : AUDIO_TIMESLICE_MS;
    this.trackEndedHandled = false;

    // tabCapture stream ids are consumed by getUserMedia in this offscreen document.
    // `mandatory` is still the documented tab-capture constraint shape.
    const constraints = {
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: input.streamId,
        },
      },
      video: false,
    } as unknown as MediaStreamConstraints;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      throw new Error(`getUserMedia for tab capture failed: ${errorMessage(error)}`);
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      stream.getTracks().forEach((track) => track.stop());
      throw new Error('Captured stream has no audio track. Is the tab still open and audible?');
    }

    this.stream = stream;

    try {
      const AudioContextCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) throw new Error('Web Audio API is unavailable in the offscreen document.');
      const audioContext = new AudioContextCtor();
      if (audioContext.state === 'suspended') {
        // Tab capture is allowed to render audio; resume is best-effort.
        try {
          await audioContext.resume();
        } catch {
          // Ignore: routing below still keeps the official pass-through graph.
        }
      }
      const sourceNode = audioContext.createMediaStreamSource(stream);
      // Chrome mutes a tab locally when capture starts. Routing the captured
      // stream to the AudioContext destination restores the user's audio.
      sourceNode.connect(audioContext.destination);
      this.audioContext = audioContext;
      this.sourceNode = sourceNode;
    } catch (error) {
      this.cleanupStream();
      this.stream = null;
      throw new Error(`Could not route captured audio: ${errorMessage(error)}`);
    }

    const abort = new AbortController();
    this.trackAbort = abort;
    for (const track of audioTracks) {
      track.addEventListener('ended', () => this.handleTrackEnded(), { signal: abort.signal });
    }

    let runId: string | null = null;
    if (input.startRecording) {
      const run = this.startNewRecorder(input.sessionId);
      runId = run.runId;
    }

    return {
      started: true,
      sessionId: input.sessionId,
      runId,
      recording: this.recorder?.state === 'recording',
    };
  }

  private async doStopCapture(): Promise<OffscreenStopData> {
    const stopData = await this.stopActiveRecorder('command');
    this.cleanupStream();
    this.stream = null;
    this.sessionId = null;
    return stopData;
  }

  private cleanupStream(): void {
    this.trackAbort?.abort();
    this.trackAbort = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // already ended
        }
      }
    }
    try {
      this.sourceNode?.disconnect();
    } catch {
      // ignore
    }
    this.sourceNode = null;
    if (this.audioContext) {
      void this.audioContext.close().catch(() => undefined);
    }
    this.audioContext = null;
  }

  private handleTrackEnded(): void {
    if (this.trackEndedHandled) return;
    this.trackEndedHandled = true;
    const sessionId = this.sessionId;
    this.emitEvent({ type: 'TRACK_ENDED', sessionId });
    void this.enqueue(async () => {
      await this.stopActiveRecorder('track_ended');
      this.cleanupStream();
      this.stream = null;
      this.recorder = null;
    }).catch((error) => {
      this.emitError(`Track-ended cleanup failed: ${errorMessage(error)}`, false);
    });
  }

  /* ------------------------------ Recorder ------------------------------- */

  private recorderData(): OffscreenStartData {
    return {
      started: false,
      sessionId: this.sessionId ?? this.activeRun?.sessionId ?? null,
      runId: this.activeRun?.runId ?? null,
      recording: this.recorder?.state === 'recording',
    };
  }

  private clearRotationTimer(): void {
    if (this.rotateTimer !== null) {
      window.clearTimeout(this.rotateTimer);
      this.rotateTimer = null;
    }
  }

  /**
   * Rotates to a fresh MediaRecorder every `timesliceMs` so EVERY emitted chunk
   * (#0, #1, #2, ...) is a complete, standalone WebM/Opus file with its own
   * EBML header. Without rotation, Chrome's `recorder.start(timeslice)` omits
   * headers on chunks #1+, causing STT APIs to fail or return empty.
   */
  private scheduleRotation(run: RecorderRun): void {
    this.clearRotationTimer();
    if (run.finalized || this.pausedByCommand || !this.stream) return;
    this.rotateTimer = window.setTimeout(() => {
      this.rotateTimer = null;
      if (run.finalized || this.pausedByCommand || !this.stream) return;
      const oldRec = this.recorder;
      if (!oldRec || oldRec.state !== 'recording') return;
      this.rotating = true;
      try {
        oldRec.stop();
      } catch {
        this.rotating = false;
      }
    }, this.timesliceMs);
  }

  private createSegmentRecorder(run: RecorderRun, mimeType: string): MediaRecorder {
    if (!this.stream) throw new Error('Cannot start recording without a captured media stream.');
    const recorder = mimeType
      ? new MediaRecorder(this.stream, { mimeType, audioBitsPerSecond: 96000 })
      : new MediaRecorder(this.stream, { audioBitsPerSecond: 96000 });

    const segmentParts: Blob[] = [];
    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        segmentParts.push(event.data);
      }
    };
    recorder.onerror = (event: Event) => {
      const maybeError = (event as Event & { error?: DOMException }).error;
      const message = maybeError?.message || 'MediaRecorder encountered an unknown error.';
      run.stopReason = 'error';
      this.emitError(`Recorder error: ${message}`, false);
    };
    recorder.onstop = () => {
      if (segmentParts.length > 0) {
        const cleanMime = (recorder.mimeType || this.mimeType || 'audio/webm').split(';')[0]?.trim() || 'audio/webm';
        const fullBlob = new Blob(segmentParts, { type: cleanMime });
        if (fullBlob.size > 0) {
          this.handleChunkData(run, cleanMime, fullBlob);
        }
      }
      if (this.rotating && !run.finalized && !this.pausedByCommand && this.stream) {
        this.rotating = false;
        try {
          const nextRec = this.createSegmentRecorder(run, mimeType);
          this.recorder = nextRec;
          nextRec.start();
          this.scheduleRotation(run);
        } catch (error) {
          this.emitError(`Segment rotation failed: ${errorMessage(error)}`, false);
          void this.finalizeRun(run, recorder);
        }
        return;
      }
      this.rotating = false;
      void this.finalizeRun(run, recorder);
    };

    return recorder;
  }

  private startNewRecorder(sessionId: string): RecorderRun {
    if (!this.stream) throw new Error('Cannot start recording without a captured media stream.');

    const mimeType = pickMimeType();
    this.mimeType = (mimeType || 'audio/webm').split(';')[0]?.trim() || 'audio/webm';
    this.pausedByCommand = false;
    this.rotating = false;

    let resolveStop!: (data: OffscreenStopData) => void;
    const stopPromise = new Promise<OffscreenStopData>((resolve) => {
      resolveStop = resolve;
    });
    const run: RecorderRun = {
      runId: randomId('run'),
      sessionId,
      seq: 0,
      chunksInRun: 0,
      pendingStartTime: this.extrapolateVideoTime(),
      writes: [],
      stopReason: 'error',
      stopPromise,
      resolveStop,
      finalized: false,
    };

    let recorder: MediaRecorder;
    try {
      recorder = this.createSegmentRecorder(run, mimeType);
    } catch (error) {
      throw new Error(`MediaRecorder could not be created: ${errorMessage(error)}`);
    }

    this.recorder = recorder;
    this.activeRun = run;
    try {
      recorder.start();
      this.scheduleRotation(run);
    } catch (error) {
      this.clearRotationTimer();
      this.recorder = null;
      this.activeRun = null;
      throw new Error(`MediaRecorder.start failed: ${errorMessage(error)}`);
    }

    this.emitEvent({ type: 'RECORDER_STARTED', sessionId, runId: run.runId });
    return run;
  }

  private async stopActiveRecorder(reason: StopReason): Promise<OffscreenStopData> {
    this.clearRotationTimer();
    this.rotating = false;
    this.pausedByCommand = false;
    const rec = this.recorder;
    const run = this.activeRun;
    if (!rec || !run) {
      return { stopped: false, sessionId: this.sessionId, runId: null, chunksInRun: 0 };
    }
    if (run.finalized) return run.stopPromise;
    run.stopReason = reason;
    if (rec.state === 'inactive') {
      // The recorder was already stopped (e.g. by rotation) but its `onstop`
      // event has not fired yet. Wait for that event to flush the final
      // `dataavailable` chunk and finalize the run; finalizing here would
      // resolve the stop before the last chunk is persisted.
      return new Promise<OffscreenStopData>((resolve) => {
        const fallback = window.setTimeout(() => {
          this.emitError(
            'Recorder stop event did not arrive in time; finalizing without waiting further.',
            false,
          );
          void this.finalizeRun(run, rec)
            .then(() => run.stopPromise)
            .then(resolve);
        }, STOP_EVENT_FALLBACK_MS);
        void run.stopPromise.then((data) => {
          window.clearTimeout(fallback);
          resolve(data);
        });
      });
    }
    try {
      rec.stop();
    } catch (error) {
      this.emitError(`Recorder.stop failed: ${errorMessage(error)}`, false);
      await this.finalizeRun(run, rec);
    }
    return run.stopPromise;
  }

  private async finalizeRun(run: RecorderRun, recorder: MediaRecorder): Promise<void> {
    if (run.finalized) return;
    run.finalized = true;
    // All dataavailable events (including the final one produced by stop()) have
    // fired before onstop; wait for their IndexedDB writes to commit.
    await Promise.allSettled(run.writes);
    if (this.recorder === recorder) this.recorder = null;
    if (this.activeRun === run) this.activeRun = null;
    this.emitEvent({
      type: 'RECORDER_STOPPED',
      sessionId: run.sessionId,
      runId: run.runId,
      reason: run.stopReason,
    });
    run.resolveStop({
      stopped: true,
      sessionId: run.sessionId,
      runId: run.runId,
      chunksInRun: run.chunksInRun,
    });
  }

  /* ------------------------------- Chunks -------------------------------- */

  private extrapolateVideoTime(): number {
    const clock = this.clock;
    const rate = Number.isFinite(clock.playbackRate) && clock.playbackRate > 0 ? clock.playbackRate : 1;
    let time = Number.isFinite(clock.videoTime) ? clock.videoTime : 0;
    if (clock.isPlaying) {
      const elapsed = Math.max(0, Date.now() - clock.syncedAtWall) / 1000;
      time += elapsed * rate;
    }
    if (clock.duration > 0) time = Math.min(time, clock.duration);
    return Math.max(0, time);
  }

  private handleChunkData(run: RecorderRun, mimeType: string, blob: Blob): void {
    const nowWall = Date.now();
    let end = this.extrapolateVideoTime();
    let start = run.pendingStartTime;

    if (!Number.isFinite(start)) start = end;
    if (end + 0.75 < start) {
      // The video was seeked backwards inside this chunk; approximate the chunk
      // as one timeslice ending at the new playhead position.
      const nominal = (this.timesliceMs / 1000) * Math.max(1, this.clock.playbackRate || 1);
      start = Math.max(0, end - nominal);
    } else if (end < start) {
      // Clock lag while paused: keep a valid, non-negative range.
      end = start;
    }

    start = roundSeconds(clamp(start, 0, Number.MAX_SAFE_INTEGER));
    end = roundSeconds(Math.max(start, end));
    run.pendingStartTime = end;
    run.seq += 1;
    run.chunksInRun += 1;

    const summary: AudioChunkSummary = {
      id: chunkIdFor(run.sessionId, run.runId, run.seq),
      sessionId: run.sessionId,
      runId: run.runId,
      seq: run.seq,
      startTime: start,
      endTime: end,
      mimeType: mimeType || 'audio/webm',
      byteSize: blob.size,
      createdAt: new Date(nowWall).toISOString(),
    };

    const record: AudioChunkRecord = { ...summary, blob };
    const write = storeAudioChunk(record)
      .then(async () => {
        try {
          // Wait for the background to receive the event before the run is
          // finalized: the offscreen document is closed right after stop, so
          // an unawaited message for the final chunk could be dropped.
          await this.emitEvent({ type: 'AUDIO_CHUNK_STORED', chunk: summary });
        } catch {
          // Event delivery is advisory; the chunk is already persisted.
        }
      })
      .catch((error) => {
        this.emitError(
          `Failed to persist audio chunk ${summary.id}: ${errorMessage(error)}`,
          false,
        );
      });
    run.writes.push(write);
  }

  private emitError(message: string, fatal: boolean): void {
    try {
      this.emitEvent({ type: 'OFFSCREEN_ERROR', message, fatal });
    } catch {
      // Event sink never throws, but keep the recorder loop safe.
    }
  }
}
