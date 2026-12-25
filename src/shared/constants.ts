/** Engine-wide constants. Keep tunables here so the background and tests agree. */

/**
 * Default pause threshold: how long a pause must last before it is treated as
 * "the user stopped to think". The engine derives the effective duration from
 * the persisted pause setting (30s / 60s / manual); this is the 30s default.
 */
export const PAUSE_DEBOUNCE_MS = 30_000;

/** Manual "Generate Note Now" while playing: how long to let the stop settle. */
export const GENERATE_NOW_SETTLE_MS = 150;

/**
 * Short / casual playback threshold (single tunable).
 *
 * A session is visible in the library/dashboard when it has at least one note
 * OR has buffered at least this many seconds of audio. Sessions below the
 * threshold stay in IndexedDB (session row, playlist videoIds, chunks, frames)
 * so returning to the video later resumes the same session; automatic draft
 * generation is skipped until the session crosses the threshold or a note is
 * saved explicitly (e.g. "Generate Note Now"). Set to 0 to disable gating.
 */
export const SESSION_VISIBILITY_THRESHOLD_SECONDS = 20;

/**
 * MediaRecorder timeslice (15s). Chunks must stay inside the Sarvam batch STT
 * window (15–20s per upload, hard cap MAX_STT_CHUNK_SECONDS) so each stored
 * chunk can be transcribed on its own without extra splitting.
 */
export const AUDIO_TIMESLICE_MS = 15_000;

/** Longest single audio chunk (seconds) the STT adapter accepts. */
export const MAX_STT_CHUNK_SECONDS = 29;

/** Opus-in-WebM is supported by Chrome's MediaRecorder and by Sarvam's batch API after upload. */
export const PREFERRED_AUDIO_MIME_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];

export const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
export const CONTENT_SCRIPT_VERSION = '1.0.0';

/** Frame extraction limits — keeps IndexedDB and exports light. */
export const MAX_FRAME_WIDTH = 1280;
export const MAX_FRAME_HEIGHT = 720;
export const FRAME_JPEG_QUALITY = 0.72;

/**
 * Ambient frame sampling. While a video plays, the background asks for a frame
 * every PERIODIC_FRAME_INTERVAL_SECONDS of content time; the content observer
 * additionally emits SCENE_CHANGED on slide-like visual cuts. Saved frames are
 * ranked against filtered moments at flush time, so only relevant ones are
 * sent to the VisionAdapter.
 */
export const PERIODIC_FRAME_INTERVAL_SECONDS = 18;
export const AUTO_FRAME_MIN_GAP_MS = 5000;
/** A sampled frame can represent a kept moment up to this far away (seconds). */
export const AUTO_FRAME_MATCH_WINDOW_SECONDS = 12;
/** Hard cap on automatic frames per session; manual captures are not capped. */
export const MAX_AUTO_FRAMES_PER_SESSION = 120;
export const MAX_VISION_FRAMES_PER_DRAFT = 6;

/** Tiny thumbnail scene-change detector settings (content script, while playing). */
export const SCENE_SAMPLE_INTERVAL_MS = 900;
export const SCENE_CHANGE_THRESHOLD = 0.085;
export const SCENE_CHANGE_COOLDOWN_MS = 3500;
export const SCENE_SAMPLE_WIDTH = 48;
export const SCENE_SAMPLE_HEIGHT = 27;

/** Background debug log retention and runtime persistence throttle. */
export const MAX_DEBUG_LOG_ENTRIES = 160;
export const RUNTIME_PERSIST_THROTTLE_MS = 1000;
export const LIVE_BROADCAST_THROTTLE_MS = 250;

/** Host permissions are limited to YouTube and the Sarvam API; these are the YouTube URLs the engine accepts. */
export const YOUTUBE_URL_PATTERNS = ['https://*.youtube.com/*', 'https://youtube.com/*'];

export const STORAGE_SESSION_RUNTIME_KEY = 'ambient-notes.runtime.v1';
export const STORAGE_LOCAL_SETTINGS_KEY = 'ambient-notes.settings.v1';
