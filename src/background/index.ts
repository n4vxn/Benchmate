import type { EngineSnapshot } from '../shared/types';
import { Engine } from './engine';
import { attachEngineRuntime } from './wiring';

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

// Shared with the sandbox runtime so background wiring cannot drift between
// the extension and the hosted simulation.
attachEngineRuntime(engine, {
  logPrefix: '[Ambient Notes]',
  resolveStartListeningStreamId: (tabId) => {
    const cached = pendingStreamIds.get(tabId);
    if (cached) {
      pendingStreamIds.delete(tabId);
      return cached;
    }
    // The worker may have restarted between the toolbar click and Start
    // Listening; recover the stream id cached in chrome.storage.session.
    const session = chrome.storage.session;
    if (!session) return undefined;
    const key = `${PENDING_STREAM_PREFIX}${tabId}`;
    return session
      .get(key)
      .then((stored) => {
        const streamId = stored?.[key];
        if (typeof streamId === 'string' && streamId.length > 0) {
          void session.remove(key).catch(() => undefined);
          return streamId;
        }
        return undefined;
      })
      .catch(() => undefined);
  },
});

/** Re-exported only so consumers/tests can refer to command result shapes without importing the engine. */
export type BackgroundCommandResult = Awaited<ReturnType<Engine['handleCommand']>>;
export type { EngineSnapshot };
