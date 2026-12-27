/**
 * Sandbox runtime bootstrap: the real Ambient Notes runtime, running inside a
 * normal web page.
 *
 *   • src/offscreen/index.ts        → real AudioCaptureController + MediaRecorder
 *                                      (registers its own onMessage listener)
 *   • src/background/engine.ts      → real Engine (IndexedDB, adapters, queue)
 *   • thin background wiring         → the same listeners as src/background/index.ts
 *                                      (that file is intentionally NOT imported:
 *                                      it would create a second engine)
 *   • src/content/observers/generic → real GenericObserver on the dummy page
 *
 * Call installChromeShim() BEFORE calling this function.
 */
import { STORAGE_LOCAL_SETTINGS_KEY } from '../shared/constants';
import { isBackgroundCommand, isOffscreenEventMessage, isYouTubeEventMessage } from '../shared/messaging';
import { installContentBridge, type ContentBridgeHandle } from './content-bridge';
import { isSandboxVideoUrl } from './shim/bridge';
import type { Engine } from '../background/engine';

export interface SandboxRuntimeHandle {
  engine: Engine;
  contentBridge: ContentBridgeHandle;
  dispose(): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function createSandboxRuntime(): Promise<SandboxRuntimeHandle> {
  // 1. Real offscreen document entry (side-effect import): registers the
  //    offscreen onMessage listener that drives the real AudioCaptureController.
  await import('../offscreen/index');

  // 2. Real background engine (IndexedDB storage, adapters, generation queue).
  const [{ Engine: RealEngine }, { errorMessage }] = await Promise.all([
    import('../background/engine'),
    import('../background/queue'),
  ]);
  const engine = new RealEngine();
  await engine.init();

  // 3. Background wiring — mirrors src/background/index.ts. Commands get a
  //    response; content/offscreen events are fire-and-forget; anything else
  //    (broadcasts to the UI) is ignored so the channel resolves to undefined.
  const onRuntimeMessage = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ): boolean | undefined => {
    if (isBackgroundCommand(message)) {
      void engine
        .handleRuntimeMessage(message, sender)
        .then((result) => sendResponse(result))
        .catch((error: unknown) => {
          console.error('[sandbox] Background command failed', message.type, error);
          sendResponse({ ok: false, code: 'INTERNAL_ERROR', message: errorMessage(error) });
        });
      return true;
    }
    if (isYouTubeEventMessage(message) || isOffscreenEventMessage(message)) {
      void engine.handleRuntimeMessage(message, sender).catch((error: unknown) => {
        console.error('[sandbox] Event handling failed', error);
      });
      return undefined;
    }
    return undefined;
  };
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  // 4. Settings live-reload (workspace writes settings straight to
  //    chrome.storage.local; debounce bursts, then reload adapters).
  let settingsReloadTimer: ReturnType<typeof setTimeout> | null = null;
  const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string): void => {
    if (areaName !== 'local') return;
    if (!changes || !(STORAGE_LOCAL_SETTINGS_KEY in changes)) return;
    if (settingsReloadTimer !== null) clearTimeout(settingsReloadTimer);
    settingsReloadTimer = setTimeout(() => {
      settingsReloadTimer = null;
      void engine.reloadSettingsFromStorage().catch((error: unknown) => {
        console.error('[sandbox] Settings reload failed', error);
      });
    }, 80);
  };
  chrome.storage.onChanged.addListener(onStorageChanged);

  // 5. Tabs wiring.
  const onTabRemoved = (tabId: number): void => {
    void engine.handleTabRemoved(tabId).catch((error: unknown) => {
      console.error('[sandbox] Tab removal handling failed', error);
    });
  };
  const onTabActivated = ({ tabId }: { tabId: number }): void => {
    void engine.handleTabActivated(tabId).catch((error: unknown) => {
      console.error('[sandbox] Tab activation handling failed', error);
    });
  };
  const onTabUpdated = (
    tabId: number,
    changeInfo: { url?: string; audible?: boolean },
    tab: chrome.tabs.Tab,
  ): void => {
    if (typeof changeInfo.url === 'string') {
      // The sandbox content bridge stays alive across SPA navigations and
      // reports video switches itself (the same role the YouTube content
      // script plays in the extension). Only non-video URLs mean the tab left
      // the video page.
      if (!isSandboxVideoUrl(changeInfo.url)) {
        void engine.handleTabUrlChanged(tabId, changeInfo.url).catch((error: unknown) => {
          console.error('[sandbox] Tab URL handling failed', error);
        });
      }
    }
    if (typeof changeInfo.audible === 'boolean') {
      void engine.handleTabAudibleChanged(tabId, changeInfo.audible, tab.active).catch((error: unknown) => {
        console.error('[sandbox] Tab audibility handling failed', error);
      });
    }
  };
  try {
    chrome.tabs.onRemoved.addListener(onTabRemoved);
    chrome.tabs.onActivated.addListener(onTabActivated);
    chrome.tabs.onUpdated.addListener(onTabUpdated as Parameters<typeof chrome.tabs.onUpdated.addListener>[0]);
  } catch (error) {
    console.warn('[sandbox] Could not attach all tab listeners', error);
  }

  // 6. Real content observer on the dummy page (answers PING_CONTENT,
  //    GET_CONTENT_STATE, SET_OBSERVING and CAPTURE_FRAME_REQUEST).
  const contentBridge = installContentBridge();

  return {
    engine,
    contentBridge,
    dispose(): void {
      if (settingsReloadTimer !== null) clearTimeout(settingsReloadTimer);
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      chrome.storage.onChanged.removeListener(onStorageChanged);
      chrome.tabs.onRemoved.removeListener(onTabRemoved);
      chrome.tabs.onActivated.removeListener(onTabActivated);
      chrome.tabs.onUpdated.removeListener(onTabUpdated as Parameters<typeof chrome.tabs.onUpdated.addListener>[0]);
      contentBridge.dispose();
    },
  };
}

/** Re-exported so error paths can format engine failures identically. */
export { messageOf };
