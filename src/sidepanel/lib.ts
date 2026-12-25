/**
 * Side-panel-only helpers: chrome messaging guards, tab/card derivations and
 * the gesture fallback for `tabCapture.getMediaStreamId`.
 */
import type { AppSettings } from '../shared/settings';
import type {
  BackgroundCommand,
  CaptureRuntimeView,
  CommandResult,
  EngineSnapshot,
  EngineState,
  LibraryData,
  TranscriptMode,
} from '../shared/types';
import { errorMessage, isRecord, openWorkspace } from '../shared/ui-utils';

export const STATE_LABELS: Record<EngineState, string> = {
  IDLE: 'IDLE',
  ARMED: 'ARMED',
  LISTENING: 'LISTENING',
  PAUSED_BUFFERING: 'PAUSED',
  AD_PAUSED: 'AD PAUSED',
  GENERATING: 'GENERATING',
  SAVED: 'SAVED',
};

export function isEngineState(value: unknown): value is EngineState {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STATE_LABELS, value);
}

/** Minimal structural guard for snapshots received over runtime messaging. */
export function isEngineSnapshot(value: unknown): value is EngineSnapshot {
  if (!isRecord(value)) return false;
  const runtime = value.runtime;
  if (!isRecord(runtime)) return false;
  return (
    isEngineState(runtime.state) &&
    typeof runtime.captureAttached === 'boolean' &&
    typeof value.serverTime === 'number' &&
    Number.isFinite(value.serverTime) &&
    Array.isArray(value.debugLog)
  );
}

export function isLibraryData(value: unknown): value is LibraryData {
  return isRecord(value) && Array.isArray(value.playlists) && Array.isArray(value.standalone);
}

/** Sends a background command and never throws: missing/garbled replies become failures. */
export async function sendCommand<T>(command: BackgroundCommand): Promise<CommandResult<T>> {
  try {
    const response: unknown = await chrome.runtime.sendMessage(command);
    if (response === undefined || response === null) {
      return {
        ok: false,
        code: 'INTERNAL_ERROR',
        message: 'No response from the background service worker',
      };
    }
    if (isRecord(response) && typeof response.ok === 'boolean') {
      return response as unknown as CommandResult<T>;
    }
    return {
      ok: false,
      code: 'INTERNAL_ERROR',
      message: 'Unexpected response from the background service worker',
    };
  } catch (error) {
    return {
      ok: false,
      code: 'INTERNAL_ERROR',
      message: `Background unreachable: ${errorMessage(error)}`,
    };
  }
}

export function formatFailure(result: Extract<CommandResult<unknown>, { ok: false }>): string {
  return `${result.message} (${result.code})`;
}

/** True only inside a real extension page (localhost preview has no `chrome.runtime.id`). */
export function hasChromeRuntime(): boolean {
  try {
    return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

/**
 * Opens the workspace tab. Uses the extension helper when `chrome.runtime.getURL`
 * exists, otherwise falls back to the dev-server path so previews never throw.
 */
export function openWorkspaceSafe(options: { sessionId?: string; tab?: string } = {}): void {
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function') {
      openWorkspace(options);
      return;
    }
  } catch {
    // Fall through to the browser fallback below.
  }
  let hash = '#/library';
  if (options.sessionId) hash = `#/session/${encodeURIComponent(options.sessionId)}`;
  window.open(`/workspace.html${hash}`, '_blank', 'noopener');
}

/* -------------------------------------------------------------------------- */
/* Audio handling presets (shared by onboarding, live pills and the hook)     */
/* -------------------------------------------------------------------------- */

export type AudioHandlingPreset = 'auto-codemix' | 'auto-translate' | 'auto-translit';

export interface AudioHandlingOption {
  value: AudioHandlingPreset;
  label: string;
  transcriptMode: TranscriptMode;
}

export const AUDIO_HANDLING_OPTIONS: ReadonlyArray<AudioHandlingOption> = [
  { value: 'auto-codemix', label: 'Auto-detect + Code-mix', transcriptMode: 'codemix' },
  { value: 'auto-translate', label: 'Auto-detect + English', transcriptMode: 'translate' },
  { value: 'auto-translit', label: 'Auto-detect + Roman', transcriptMode: 'translit' },
];

/** Maps stored settings onto the onboarding audio-handling preset. */
export function audioHandlingFromSettings(settings: AppSettings): AudioHandlingPreset {
  if (settings.defaultInputLanguage === 'auto') {
    if (settings.defaultTranscriptMode === 'translate') return 'auto-translate';
    if (settings.defaultTranscriptMode === 'translit') return 'auto-translit';
  }
  return 'auto-codemix';
}

/** Compact label for the audio pill in the live bar. */
export function audioPillLabel(settings: AppSettings): string {
  const preset = audioHandlingFromSettings(settings);
  if (preset === 'auto-translate') return 'Audio: English';
  if (preset === 'auto-translit') return 'Audio: Roman';
  return 'Audio: Auto (Code-mix)';
}

export function audioHandlingToastLabel(mode: TranscriptMode): string {
  if (mode === 'translate') return 'English (Translate)';
  if (mode === 'translit') return 'Roman (Translit)';
  return 'Auto (Code-mix)';
}

/**
 * Obtains a tabCapture stream id inside the panel's click gesture. Used only
 * when the background replies GESTURE_REQUIRED to START_LISTENING.
 */
export function requestTabCaptureStreamId(targetTabId: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    try {
      chrome.tabCapture.getMediaStreamId({ targetTabId }, (streamId: string) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          reject(new Error(lastError.message ?? 'Tab capture permission was denied'));
          return;
        }
        if (!streamId) {
          reject(new Error('No stream id was returned for this tab'));
          return;
        }
        resolve(streamId);
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export interface CurrentTab {
  id: number | null;
  url: string | undefined;
  title: string | undefined;
}

export function parseTab(tab: chrome.tabs.Tab | undefined): CurrentTab {
  if (!tab || typeof tab.id !== 'number') return { id: null, url: undefined, title: undefined };
  return { id: tab.id, url: tab.url, title: tab.title };
}

export function isYouTubeUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    return url.hostname.toLowerCase().includes('youtube.com');
  } catch {
    return false;
  }
}

/** Any regular HTTP(S) web page can be captured (YouTube or any other video site). */
export function isCapturableTabUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

export type CardMode = 'here' | 'other-live' | 'other-idle';

/** Which runtime (if any) the capture card should describe for the active tab. */
export function getCardMode(rt: CaptureRuntimeView | null, currentTabId: number | null): CardMode {
  if (!rt) return 'other-idle';
  if (rt.activeTabId === null || rt.activeTabId === currentTabId) return 'here';
  return rt.captureAttached ? 'other-live' : 'other-idle';
}

export function getDisplayState(mode: CardMode, rt: CaptureRuntimeView | null): EngineState {
  if (!rt) return 'IDLE';
  return mode === 'other-idle' ? 'IDLE' : rt.state;
}

export function isAttachedHere(rt: CaptureRuntimeView | null, currentTabId: number | null): boolean {
  return rt !== null && rt.captureAttached && currentTabId !== null && rt.activeTabId === currentTabId;
}

export interface CardVideoInfo {
  title: string;
  channel: string;
  playlistTitle: string | null;
  showStandalone: boolean;
}

export function getCardVideoInfo(
  mode: CardMode,
  rt: CaptureRuntimeView | null,
  currentTab: CurrentTab | null,
  capturable: boolean,
  youTubeTab = false,
): CardVideoInfo {
  if (rt && mode !== 'other-idle') {
    const video = rt.video;
    const playlistTitle = (rt.playlistTitle ?? video?.playlistTitle ?? '').trim() || null;
    if (video) {
      return {
        title: video.title.trim() || 'Untitled video',
        channel: video.channel.trim(),
        playlistTitle,
        showStandalone: true,
      };
    }
    const tabTitle = mode === 'here' ? (currentTab?.title ?? '').trim() : '';
    const waitingTitle = rt.state === 'IDLE' ? 'No video captured yet' : 'Waiting for video details…';
    return { title: tabTitle || waitingTitle, channel: '', playlistTitle, showStandalone: true };
  }

  if (currentTab === null) {
    return { title: 'Checking this tab…', channel: '', playlistTitle: null, showStandalone: false };
  }
  if (currentTab.id === null) {
    return {
      title: 'No active tab',
      channel: 'Open a video page to start',
      playlistTitle: null,
      showStandalone: false,
    };
  }

  // No capture for this tab: describe the browser tab itself so the card is never misleading.
  const tabTitle = (currentTab.title ?? '').trim();
  const isYouTubeTab = capturable && youTubeTab;
  return {
    title: tabTitle || (capturable ? 'Video tab' : 'No video yet'),
    channel: capturable
      ? isYouTubeTab
        ? 'YouTube tab · not listening'
        : 'Video tab · not listening'
      : 'Open a video page to start',
    playlistTitle: null,
    showStandalone: false,
  };
}

/** Static hint text; the live PAUSED_BUFFERING countdown is rendered by CaptureCard. */
export function getHintText(mode: CardMode, rt: CaptureRuntimeView | null, capturable: boolean): string {
  if (!rt) return 'Loading engine state…';
  if (mode === 'other-idle') {
    return capturable
      ? 'Start listening on this tab to capture audio and notes.'
      : 'Open a YouTube or other video page and start listening.';
  }
  switch (rt.state) {
    case 'PAUSED_BUFFERING':
      return rt.pauseDeadline === null
        ? 'Paused · auto-draft is manual — press Generate Note Now or play to continue.'
        : 'Paused — generating soon unless playback resumes';
    case 'AD_PAUSED':
      return 'Ad playing — buffering paused';
    case 'ARMED':
      return rt.chunkCount > 0
        ? 'Auto-draft cancelled — press play to continue listening, or Generate Note Now.'
        : 'Press play to start catching audio';
    case 'GENERATING':
      return 'Drafting note from buffered audio…';
    case 'SAVED':
      return 'Note saved — press play to keep listening';
    case 'LISTENING':
      return 'Listening along — audio is buffered in the background';
    case 'IDLE':
    default:
      return capturable
        ? 'Start listening on this tab to capture audio and notes.'
        : 'Open a YouTube or other video page and start listening.';
  }
}
