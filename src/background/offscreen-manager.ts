import { OFFSCREEN_DOCUMENT_PATH } from '../shared/constants';
import { errorMessage } from './queue';

let creationInFlight: Promise<void> | null = null;

export async function hasOffscreenDocument(): Promise<boolean> {
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)],
    });
    return contexts.length > 0;
  } catch {
    return false;
  }
}

/**
 * Idempotent offscreen creation. Chrome rejects a second offscreen document with
 * "Only a single offscreen document may be created"; concurrent callers share
 * one creation promise and the race error is treated as success.
 */
export async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  if (creationInFlight) {
    await creationInFlight;
    return;
  }
  creationInFlight = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: [chrome.offscreen.Reason.USER_MEDIA, chrome.offscreen.Reason.AUDIO_PLAYBACK],
      justification:
        'Capture audio from the active YouTube tab, keep it audible to the user, and persist timestamped audio chunks while the service worker is idle.',
    })
    .catch((error: unknown) => {
      if (!/single offscreen document/i.test(errorMessage(error))) throw error;
    })
    .finally(() => {
      creationInFlight = null;
    });
  await creationInFlight;
}

export async function closeOffscreenDocument(): Promise<void> {
  try {
    if (await hasOffscreenDocument()) {
      await chrome.offscreen.closeDocument();
    }
  } catch (error) {
    // Tab/offscreen teardown can race with Chrome closing it automatically.
    console.warn('[Ambient Notes] closeOffscreenDocument failed', error);
  }
}
