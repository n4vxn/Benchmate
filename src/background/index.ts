import { STORAGE_LOCAL_SETTINGS_KEY } from '../shared/constants';
import {
  isBackgroundCommand,
  isOffscreenEventMessage,
  isYouTubeEventMessage,
} from '../shared/messaging';
import type { BackgroundCommand, EngineSnapshot } from '../shared/types';
import { Engine } from './engine';
import { errorMessage } from './queue';

/**
 * MV3 background service worker entry point.
 *
 * Listeners are registered synchronously at the top level (required for MV3
 * event wake-ups). Engine.init() restores persisted ownership from
 * chrome.storage.session and reconciles with the offscreen recorder.
 */
const engine = new Engine();
void engine.init();

function configureSidePanel(): void {
  try {
    void chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: false })
      .catch((error: unknown) => console.warn('[Benchmate] setPanelBehavior failed', error));
  } catch (error) {
    console.warn('[Benchmate] sidePanel API unavailable', error);
  }
}

configureSidePanel();

// Explicitly handle toolbar icon clicks so Chrome grants `activeTab` and
// `tabCapture` permission immediately on that tab, then open the side panel.
// Stored in `chrome.storage.session` so it survives MV3 worker restarts.
const PENDING_STREAM_PREFIX = 'pendingStreamId:';
const pendingStreamIds = new Map<number, string>();

if (typeof chrome !== 'undefined' && chrome.action?.onClicked) {
  chrome.action.onClicked.addListener((tab) => {
    const tabId = tab?.id;
    if (typeof tabId !== 'number') return;

    // Open side panel immediately in the user gesture.
    try {
      void chrome.sidePanel.open({ tabId });
    } catch {
      // ignore if unsupported
    }

    // Grab a tabCapture streamId while `activeTab` is freshly invoked.
    try {
      if (chrome.tabCapture?.getMediaStreamId) {
        chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
          if (chrome.runtime.lastError || !streamId) {
            console.warn('[Benchmate] action.onClicked getMediaStreamId failed:', chrome.runtime.lastError?.message);
            return;
          }
          pendingStreamIds.set(tabId, streamId);
          void chrome.storage.session?.set({ [`${PENDING_STREAM_PREFIX}${tabId}`]: streamId }).catch(() => {});
        });
      }
    } catch (error) {
      console.warn('[Benchmate] action.onClicked getMediaStreamId threw:', error);
    }
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  configureSidePanel();
  console.info(`[Ambient Notes] installed/updated (${details.reason})`);
});

chrome.runtime.onStartup.addListener(() => {
  configureSidePanel();
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (isBackgroundCommand(message)) {
    const command = message as BackgroundCommand;
    const respond = (): void => {
      void engine
        .handleRuntimeMessage(command, sender)
        .then((result) => sendResponse(result))
        .catch((error: unknown) => {
          console.error('[Ambient Notes] Command failed', command.type, error);
          const failureResult = {
            ok: false,
            code: 'INTERNAL_ERROR',
            message: errorMessage(error),
          };
          sendResponse(failureResult);
        });
    };

    if (command.type === 'START_LISTENING' && !command.streamId && typeof command.tabId === 'number') {
      const cached = pendingStreamIds.get(command.tabId);
      if (cached) {
        pendingStreamIds.delete(command.tabId);
        (command as BackgroundCommand & { streamId?: string }).streamId = cached;
        respond();
        return true;
      }
      // The worker may have restarted between the toolbar click and Start
      // Listening; recover the stream id cached in chrome.storage.session.
      const key = `${PENDING_STREAM_PREFIX}${command.tabId}`;
      void chrome.storage.session
        ?.get(key)
        .then((stored) => {
          const streamId = stored?.[key];
          if (typeof streamId === 'string' && streamId.length > 0) {
            (command as BackgroundCommand & { streamId?: string }).streamId = streamId;
            void chrome.storage.session?.remove(key).catch(() => undefined);
          }
        })
        .catch(() => undefined)
        .finally(() => respond());
      return true;
    }

    respond();
    return true; // async command response
  }

  if (isYouTubeEventMessage(message) || isOffscreenEventMessage(message)) {
    // Content events and offscreen events are fire-and-forget; processing them
    // should never throw back into the sender's message channel.
    void engine.handleRuntimeMessage(message, sender).catch((error: unknown) => {
      console.error('[Ambient Notes] Event handling failed', error);
    });
    return undefined;
  }

  return undefined;
});

/**
 * The workspace writes settings straight to chrome.storage.local. Debounce the
 * change event so a burst of writes (API key + defaults) applies once, then let
 * the engine reload settings/adapters without waiting for SETTINGS_UPDATED.
 */
let settingsReloadTimer: ReturnType<typeof setTimeout> | null = null;
if (chrome.storage?.onChanged?.addListener) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (!changes || !(STORAGE_LOCAL_SETTINGS_KEY in changes)) return;
    if (settingsReloadTimer !== null) clearTimeout(settingsReloadTimer);
    settingsReloadTimer = setTimeout(() => {
      settingsReloadTimer = null;
      void engine.reloadSettingsFromStorage().catch((error: unknown) => {
        console.error('[Ambient Notes] Settings reload failed', error);
      });
    }, 80);
  });
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void engine.handleTabRemoved(tabId).catch((error: unknown) => {
    console.error('[Ambient Notes] Tab removal handling failed', error);
  });
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void engine.handleTabActivated(tabId).catch((error: unknown) => {
    console.error('[Ambient Notes] Tab activation handling failed', error);
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (typeof changeInfo.url === 'string') {
    void engine.handleTabUrlChanged(tabId, changeInfo.url).catch((error: unknown) => {
      console.error('[Ambient Notes] Tab URL handling failed', error);
    });
  }
  if (typeof changeInfo.audible === 'boolean') {
    void engine.handleTabAudibleChanged(tabId, changeInfo.audible, tab.active).catch((error: unknown) => {
      console.error('[Ambient Notes] Tab audibility handling failed', error);
    });
  }
});

/** Re-exported only so consumers/tests can refer to command result shapes without importing the engine. */
export type BackgroundCommandResult = Awaited<ReturnType<Engine['handleCommand']>>;
export type { EngineSnapshot };
