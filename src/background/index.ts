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
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch((error: unknown) => console.warn('[Ambient Notes] setPanelBehavior failed', error));
  } catch (error) {
    console.warn('[Ambient Notes] sidePanel API unavailable', error);
  }
}

configureSidePanel();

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
