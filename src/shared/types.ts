/**
 * Shared, strictly-typed contracts for the Ambient Notes YouTube extension.
 * Every context (content script, service worker, offscreen document, side panel)
 * imports from this file so the message and persistence boundaries stay honest.
 */

import type { AppSettings, PauseThresholdSetting } from './settings';

export type ISODateString = string;

/* -------------------------------------------------------------------------- */
/* Engine state                                                               */
/* -------------------------------------------------------------------------- */

export type EngineState =
  | 'IDLE'
  | 'ARMED'
  | 'LISTENING'
  | 'PAUSED_BUFFERING'
  | 'AD_PAUSED'
  | 'GENERATING'
  | 'SAVED';

export type DebugSource =
  | 'background'
  | 'content'
  | 'offscreen'
  | 'storage'
  | 'adapters'
  | 'sidepanel';

export type DebugLevel = 'info' | 'event' | 'warn' | 'error';

export interface DebugLogEntry {
  id: string;
  at: number;
  source: DebugSource;
  level: DebugLevel;
  message: string;
  detail?: string;
}

export const MAX_DEBUG_ENTRIES = 160;

/* -------------------------------------------------------------------------- */
/* YouTube / video metadata                                                   */
/* -------------------------------------------------------------------------- */

export type VideoSource = 'watch' | 'shorts' | 'live' | 'unknown';

export interface VideoChapter {
  time: number;
  title: string;
}

export interface VideoMetadata {
  videoId: string;
  title: string;
  channel: string;
  url: string;
  /** Seconds. 0 when YouTube has not reported a finite duration yet. */
  duration: number;
  playlistId: string | null;
  playlistTitle: string | null;
  /** 1-based position from YouTube's `index=` parameter, when present. */
  playlistIndex: number | null;
  description: string;
  chapters: VideoChapter[];
  source: VideoSource;
  /** How the content was captured; defaults to 'youtube' for YouTube sessions. */
  sourceType?: SessionSourceType;
}

export const UNKNOWN_VIDEO_TITLE = 'Untitled YouTube video';
export const UNKNOWN_CHANNEL_NAME = 'Unknown channel';

/* -------------------------------------------------------------------------- */
/* Persistence records (IndexedDB)                                            */
/* -------------------------------------------------------------------------- */

export interface PlaylistRecord {
  /** YouTube list id, e.g. PL... or RD... */
  id: string;
  title: string;
  channel: string;
  /** YouTube video ids in playback order. Session ids are derived via sessionIdForVideo(). */
  videoIds: string[];
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export type SessionStatus = 'buffering' | 'paused' | 'noted';

/** How a session's audio was captured. */
export type SessionSourceType = 'youtube' | 'generic' | 'audio-only';

export type TimeRange = [number, number];

/** How speech is transcribed: code-mixed as spoken, translated to English, or romanized. */
export type TranscriptMode = 'codemix' | 'translate' | 'translit';

/** Where a note's target-language text came from. */
export type TranslationSource = 'sarvam-105b' | 'mayura' | 'sarvam-translate';

/** 'auto' lets the transcriber detect the spoken language; otherwise a BCP-47-ish code such as 'hi-IN'. */
export type InputLanguageOverride = 'auto' | string;

export type ChunkTranscriptStatus = 'pending' | 'processing' | 'done' | 'failed';

/** JSON-safe transcript segment cached on an audio chunk (mirrors the adapter TranscriptSegment). */
export interface CachedTranscriptSegment {
  id: string;
  startTime: number;
  endTime: number;
  text: string;
  confidence: number;
  chunkId: string | null;
}

export interface SessionRecord {
  /** Deterministic id: `session_<videoId>` (one session per video). */
  id: string;
  videoId: string;
  playlistId: string | null;
  playlistIndex: number | null;
  title: string;
  channel: string;
  url: string;
  duration: number;
  status: SessionStatus;
  /** Merged, sorted, non-overlapping watched ranges in video seconds. */
  watchedRanges: TimeRange[];
  /** Sum of watchedRanges in seconds. */
  totalBufferedSeconds: number;
  description: string;
  chapters: VideoChapter[];
  createdAt: ISODateString;
  updatedAt: ISODateString;
  /** Spoken language detected from transcription, or null before any speech was transcribed. */
  detectedLanguage?: string | null;
  /** 'auto' or a forced input language code (Sarvam `language_code`). */
  inputLanguageOverride?: InputLanguageOverride;
  /** How transcript text is produced for this session. Defaults to 'codemix'. */
  transcriptMode?: TranscriptMode;
  /** Target language for generated notes. Defaults to 'en-IN'. */
  noteLanguage?: string;
  /** Capture source. Normalized on read: YouTube pages -> 'youtube', other sites -> 'generic'/'audio-only'. */
  sourceType?: SessionSourceType;
  /** Normalized lowercase concept tags extracted alongside notes (manually editable). */
  concepts?: string[];
}

export interface AudioChunkRecord {
  /** Deterministic: `${sessionId}__${runId}__${zero-padded run sequence}`. */
  id: string;
  sessionId: string;
  runId: string;
  /** 1-based sequence within a recorder run. */
  seq: number;
  /** Video timestamp (seconds) at the start of this chunk. */
  startTime: number;
  /** Video timestamp (seconds) at the end of this chunk. */
  endTime: number;
  blob: Blob;
  mimeType: string;
  byteSize: number;
  createdAt: ISODateString;
  /* -------- Optional per-chunk transcription cache (older records lack these) -------- */
  transcriptStatus?: ChunkTranscriptStatus;
  transcriptText?: string;
  transcriptSegments?: CachedTranscriptSegment[];
  transcriptLanguage?: string | null;
  transcriptionAttempts?: number;
  transcriptionError?: string | null;
  updatedAt?: string;
}

/** JSON-safe chunk metadata (no Blob) used in messages and detail views. */
export type AudioChunkSummary = Omit<AudioChunkRecord, 'blob'>;

export type FrameTriggerReason = 'manual' | 'moment_filter' | 'flush' | 'periodic' | 'scene_change';

export interface FrameRecord {
  id: string;
  sessionId: string;
  /** Video timestamp (seconds) the frame represents. */
  timestamp: number;
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
  triggerReason: FrameTriggerReason;
  createdAt: ISODateString;
}

export type NoteStatus = 'draft' | 'final';

export interface TimelineEntry {
  startTime: number;
  endTime: number;
  takeaway: string;
  frameId: string | null;
}

export interface ReviewQuestion {
  question: string;
  timestamp: number | null;
}

export interface NoteRecord {
  id: string;
  sessionId: string;
  /** Starts at 1 and increments per session; earlier versions are retained. */
  version: number;
  status: NoteStatus;
  contentMarkdown: string;
  timelineEntries: TimelineEntry[];
  reviewQuestions: ReviewQuestion[];
  generatedAt: ISODateString;
  provider: string;
  title: string;
  chunkCount: number;
  keptMomentCount: number;
  skippedMomentCount: number;
  frameIds: string[];
  /** Target language the note markdown was produced in. */
  language?: string;
  /** 'sarvam-105b' when generated directly in the target language, or the translator used; null for mocks/untranslated. */
  translationSource?: TranslationSource | null;
  /** ISO timestamp for this note version. */
  versionTimestamp?: ISODateString;
  /** User-edited markdown override for this version; generated `contentMarkdown` is preserved. */
  userEditedMarkdown?: string | null;
}

/* -------------------------------------------------------------------------- */
/* Quiz cards & chat messages (IndexedDB stores)                              */
/* -------------------------------------------------------------------------- */

export type QuizCardStatus = 'new' | 'got_it' | 'review';

/** Persisted active-recall card for a session (editable, with study status). */
export interface QuizCardRecord {
  id: string;
  sessionId: string;
  question: string;
  answer: string;
  timestampSec: number | null;
  status: QuizCardStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

/** Quiz item accepted from a note draft before persistence. */
export interface QuizQuestionDraft {
  question: string;
  answer?: string;
  timestampSec?: number | null;
}

export type ChatScope = 'session' | 'global';

export interface ChatCitationRecord {
  sessionId: string;
  sessionTitle: string;
  startTime: number | null;
  label: string;
}

/** Persisted chat message (session-scoped or library-wide). */
export interface ChatMessageRecord {
  id: string;
  scope: ChatScope;
  sessionId: string | null;
  role: 'user' | 'assistant';
  content: string;
  citations?: ChatCitationRecord[];
  createdAt: ISODateString;
}

/* -------------------------------------------------------------------------- */
/* Library / detail / export view models                                      */
/* -------------------------------------------------------------------------- */

export interface SessionLibraryItem extends SessionRecord {
  chunkCount: number;
  frameCount: number;
  noteCount: number;
  latestNoteVersion: number | null;
}

export interface PlaylistLibraryGroup {
  playlist: PlaylistRecord;
  sessions: SessionLibraryItem[];
}

export interface LibraryData {
  playlists: PlaylistLibraryGroup[];
  standalone: SessionLibraryItem[];
  generatedAt: ISODateString;
}

export interface SessionDetail {
  session: SessionRecord;
  playlist: PlaylistRecord | null;
  chunks: AudioChunkSummary[];
  frames: FrameRecord[];
  notes: NoteRecord[];
  latestNote: NoteRecord | null;
}

export type ExportFormat = 'json' | 'markdown';

export interface ExportPayload {
  filename: string;
  mimeType: string;
  content: string;
}

/* -------------------------------------------------------------------------- */
/* Runtime snapshot exposed to the side panel                                 */
/* -------------------------------------------------------------------------- */

export interface CaptureRuntimeView {
  /** Tab currently owned by the engine, or null when completely idle. */
  activeTabId: number | null;
  state: EngineState;
  /** False once the user pressed Stop (or the tab closed); the snapshot may still show the last session. */
  captureAttached: boolean;
  sessionId: string | null;
  video: VideoMetadata | null;
  playlistTitle: string | null;
  currentTime: number;
  duration: number;
  playbackRate: number;
  isPlaying: boolean;
  isAd: boolean;
  /** Number of persisted audio chunks for the current session. */
  chunkCount: number;
  /** Merged watched/buffered seconds for the current session. */
  bufferedSeconds: number;
  noteCount: number;
  latestNoteVersion: number | null;
  currentNoteId: string | null;
  dirtyChunks: boolean;
  pauseDeadline: number | null;
  lastError: string | null;
  startedAt: number | null;
  updatedAt: number;
  /** Short preview of the latest transcribed speech (rolling live transcription). Empty until something is transcribed. */
  latestTranscript: string;
  /** Spoken language detected from transcription, or null when unknown / not yet detected. */
  detectedLanguage: string | null;
  /** Auto-draft pause threshold currently in effect: 30s, 60s, or 'manual' (no automatic draft on pause). */
  pauseThresholdSeconds: PauseThresholdSetting;
}

export interface EngineSnapshot {
  runtime: CaptureRuntimeView;
  debugLog: DebugLogEntry[];
  serverTime: number;
}

/* -------------------------------------------------------------------------- */
/* Content script <-> background                                              */
/* -------------------------------------------------------------------------- */

export interface ContentStateSnapshot {
  video: VideoMetadata | null;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  isAd: boolean;
  playbackRate: number;
  capturedAt: number;
}

export interface LiveFrame {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
  /** Video timestamp (seconds) at which the frame was grabbed. */
  videoTime: number;
}

interface YouTubeEventBase {
  at: number;
  url: string;
  videoId: string | null;
}

export interface VideoLoadedEvent extends YouTubeEventBase {
  type: 'VIDEO_LOADED';
  video: VideoMetadata;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  isAd: boolean;
  playbackRate: number;
}

export interface PlayEvent extends YouTubeEventBase {
  type: 'PLAY';
  videoId: string;
  currentTime: number;
  duration: number;
  playbackRate: number;
}

export interface PauseEvent extends YouTubeEventBase {
  type: 'PAUSE';
  videoId: string;
  currentTime: number;
  duration: number;
  playbackRate: number;
}

export interface SeekEvent extends YouTubeEventBase {
  type: 'SEEK';
  videoId: string;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
}

export interface EndedEvent extends YouTubeEventBase {
  type: 'ENDED';
  videoId: string;
  currentTime: number;
  duration: number;
}

export interface AdStartEvent extends YouTubeEventBase {
  type: 'AD_START';
}

export interface AdEndEvent extends YouTubeEventBase {
  type: 'AD_END';
  currentTime: number;
  duration: number;
  isPlaying: boolean;
}

export interface MetadataUpdatedEvent extends YouTubeEventBase {
  type: 'METADATA_UPDATED';
  video: VideoMetadata;
  duration: number;
}

/**
 * Emitted by the content observer's tiny thumbnail differ when the video image
 * changes substantially (new slide, code panel, camera cut) or right after a
 * seek/ad/start. The background answers with a throttled CAPTURE_FRAME_REQUEST.
 */
export interface SceneChangedEvent extends YouTubeEventBase {
  type: 'SCENE_CHANGED';
  videoId: string;
  currentTime: number;
  difference: number;
  cause: 'visual' | 'seek' | 'start' | 'resume';
}

export interface TickEvent extends YouTubeEventBase {
  type: 'TICK';
  videoId: string;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  isAd: boolean;
  playbackRate: number;
}

export interface VideoUnloadedEvent extends YouTubeEventBase {
  type: 'VIDEO_UNLOADED';
  videoId: null;
}

export type YouTubeEvent =
  | VideoLoadedEvent
  | PlayEvent
  | PauseEvent
  | SeekEvent
  | EndedEvent
  | AdStartEvent
  | AdEndEvent
  | MetadataUpdatedEvent
  | SceneChangedEvent
  | TickEvent
  | VideoUnloadedEvent;

/** Content -> background envelope. */
export interface YouTubeEventMessage {
  target: 'background';
  source: 'youtube';
  event: YouTubeEvent;
}

/** Background -> content commands. */
export interface GetContentStateCommand {
  target: 'youtube-content';
  type: 'GET_CONTENT_STATE';
}

export interface PingContentCommand {
  target: 'youtube-content';
  type: 'PING_CONTENT';
}

/**
 * The observer only streams events while the engine is listening on this tab.
 * This keeps idle YouTube tabs (and an idle service worker) quiet.
 */
export interface SetObservingCommand {
  target: 'youtube-content';
  type: 'SET_OBSERVING';
  observing: boolean;
}

/** The content-script half of the frame capture handshake (see FrameResultResponse). */
export interface CaptureFrameRequestCommand {
  target: 'youtube-content';
  type: 'CAPTURE_FRAME_REQUEST';
  requestId: string;
  reason: FrameTriggerReason;
}

/** Requests the active video element to start playing if it is paused. */
export interface PlayVideoCommand {
  target: 'youtube-content';
  type: 'PLAY_VIDEO';
}

export type ContentCommand =
  | GetContentStateCommand
  | PingContentCommand
  | SetObservingCommand
  | CaptureFrameRequestCommand
  | PlayVideoCommand;

export interface ContentPongResponse {
  ok: true;
  contentVersion: string;
}

export interface FrameResultResponse {
  ok: boolean;
  frame?: LiveFrame;
  error?: string;
}

export interface ObservingResponse {
  ok: true;
  observing: boolean;
}

export type ContentCommandResponse =
  | ContentStateSnapshot
  | ContentPongResponse
  | ObservingResponse
  | FrameResultResponse;

/* -------------------------------------------------------------------------- */
/* Offscreen document <-> background                                          */
/* -------------------------------------------------------------------------- */

/**
 * A lightweight clock snapshot. Offscreen extrapolates the live video time with
 * wall-clock time while the video is playing so every chunk gets timestamps even
 * between clock syncs.
 */
export interface RecorderClock {
  videoTime: number;
  duration: number;
  isPlaying: boolean;
  playbackRate: number;
  /** Wall-clock milliseconds (Date.now) when videoTime was sampled. */
  syncedAtWall: number;
}

export type OffscreenCommand =
  | { target: 'offscreen'; command: 'PING' }
  | {
      target: 'offscreen';
      command: 'START_CAPTURE';
      streamId: string;
      sessionId: string;
      clock: RecorderClock;
      startRecording: boolean;
      timesliceMs?: number;
    }
  | { target: 'offscreen'; command: 'STOP_CAPTURE' }
  | { target: 'offscreen'; command: 'START_RECORDING'; sessionId: string; clock: RecorderClock }
  | { target: 'offscreen'; command: 'STOP_RECORDING' }
  | { target: 'offscreen'; command: 'PAUSE_RECORDING' }
  | { target: 'offscreen'; command: 'RESUME_RECORDING' }
  | { target: 'offscreen'; command: 'SYNC_CLOCK'; clock: RecorderClock };

export interface OffscreenPingData {
  alive: true;
  hasStream: boolean;
  recording: boolean;
  paused: boolean;
  sessionId: string | null;
  runId: string | null;
  sequence: number;
}

export interface OffscreenStopData {
  stopped: boolean;
  sessionId: string | null;
  runId: string | null;
  chunksInRun: number;
}

export interface OffscreenStartData {
  started: boolean;
  sessionId: string | null;
  runId: string | null;
  recording: boolean;
}

export type OffscreenCommandData = OffscreenPingData | OffscreenStopData | OffscreenStartData | { ok: true };

export interface OffscreenCommandResponse {
  ok: boolean;
  error?: string;
  data?: OffscreenCommandData;
}

export type OffscreenEvent =
  | { type: 'AUDIO_CHUNK_STORED'; chunk: AudioChunkSummary }
  | { type: 'RECORDER_STARTED'; sessionId: string; runId: string }
  | { type: 'RECORDER_STOPPED'; sessionId: string; runId: string; reason: 'command' | 'error' | 'track_ended' }
  | { type: 'TRACK_ENDED'; sessionId: string | null }
  | { type: 'OFFSCREEN_ERROR'; message: string; fatal: boolean };

export interface OffscreenEventMessage {
  target: 'background';
  source: 'offscreen';
  event: OffscreenEvent;
}

/* -------------------------------------------------------------------------- */
/* Side panel <-> background                                                  */
/* -------------------------------------------------------------------------- */

export type CommandErrorCode =
  | 'NOT_YOUTUBE_TAB'
  | 'NO_ACTIVE_VIDEO'
  | 'CONTENT_SCRIPT_UNAVAILABLE'
  | 'GESTURE_REQUIRED'
  | 'OFFSCREEN_UNAVAILABLE'
  | 'CAPTURE_FAILED'
  | 'NOT_ACTIVE_TAB'
  | 'NO_SESSION'
  | 'NO_AUDIO_BUFFERED'
  | 'BUSY'
  | 'NOT_FOUND'
  | 'INTERNAL_ERROR';

export type CommandResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: CommandErrorCode; message: string };

export type BackgroundCommand =
  | { target: 'background'; type: 'GET_ENGINE_STATE'; tabId?: number }
  | { target: 'background'; type: 'START_LISTENING'; tabId: number; streamId?: string }
  | { target: 'background'; type: 'STOP_LISTENING'; tabId: number }
  | { target: 'background'; type: 'GENERATE_NOW'; tabId: number }
  | { target: 'background'; type: 'CAPTURE_FRAME_NOW'; tabId: number }
  | { target: 'background'; type: 'GET_LIBRARY' }
  | { target: 'background'; type: 'GET_SESSION_DETAIL'; sessionId: string }
  | { target: 'background'; type: 'EXPORT_VIDEO'; sessionId: string; format: ExportFormat }
  | { target: 'background'; type: 'EXPORT_PLAYLIST'; playlistId: string; format: ExportFormat }
  | { target: 'background'; type: 'CLEAR_STORAGE' }
  | { target: 'background'; type: 'CANCEL_PENDING_FLUSH'; tabId: number }
  | { target: 'background'; type: 'SETTINGS_UPDATED'; settings: AppSettings }
  | {
      target: 'background';
      type: 'SET_SESSION_OPTIONS';
      sessionId: string;
      patch: {
        transcriptMode?: TranscriptMode;
        noteLanguage?: string;
        inputLanguageOverride?: InputLanguageOverride;
      };
    }
  | {
      target: 'background';
      type: 'REGENERATE_NOTE';
      sessionId: string;
      noteLanguage?: string;
      transcriptMode?: TranscriptMode;
    };

export type BackgroundBroadcast =
  | { target: 'sidepanel'; type: 'ENGINE_STATE'; snapshot: EngineSnapshot }
  | { target: 'sidepanel'; type: 'LIBRARY_CHANGED' };

/** Anything that may arrive in chrome.runtime.onMessage. */
export type RuntimeMessage =
  | BackgroundCommand
  | BackgroundBroadcast
  | YouTubeEventMessage
  | OffscreenCommand
  | OffscreenEventMessage;

/* Adapter interfaces live in src/adapters/types.ts and import from this module. */
