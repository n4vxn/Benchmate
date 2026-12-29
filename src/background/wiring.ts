import { STORAGE_LOCAL_SETTINGS_KEY } from '../shared/constants';
import {
  isBackgroundCommand,
  isOffscreenEventMessage,
  isYouTubeEventMessage,
} from '../shared/messaging';
import type { BackgroundCommand } from '../shared/types';
import type { Engine } from './engine';
import { errorMessage } from './queue';

/**
 * Shared background wiring used by BOTH the MV3 service worker
 * (`src/background/index.ts`) and the hosted sandbox runtime
 * (`src/sandbox/runtime.ts`).
 *
 * Keeping the message, settings and tab listeners here means a future change
 * to background wiring automatically applies to the sandbox too, instead of
 * drifting between the two entry points.
 */
export interface EngineRuntimeWiringOptions {
  /** Log prefix, e.g. `[Ambient Notes]` or `[sandbox]`. */
  logPrefix?: string;
  /**
   * Return true when a tab URL change should be ignored because the content
   * observer owns video switches on that page (YouTube video pages in the
   * extension, TubeLab watch pages in the sandbox).
   */
  ignoreUrlChange?: (url: string) => boolean;
  /**
   * Optional resolver for START_LISTENING commands that arrive without a
   * streamId (the extension caches one from the toolbar click gesture).
   * May return synchronously or as a promise.
   */
  resolveStartListeningStreamId?: (tabId: number) => string | undefined | Promise<string | undefined>;
}

export interface EngineRuntimeWiringHandle {
  dispose(): void;
}

export function attachEngineRuntime(
  engine: Engine,
  options: EngineRuntimeWiringOptions = {},
): EngineRuntimeWiringHandle {
  const logPrefix = options.logPrefix ?? '[Ambient Notes]';

  const onRuntimeMessage = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ): boolean | undefined => {
    if (isBackgroundCommand(message)) {
      const command = message as BackgroundCommand;
      const respond = (): void => {
        void engine
          .handleRuntimeMessage(command, sender)
          .then((result) => sendResponse(result))
          .catch((error: unknown) => {
            console.error(`${logPrefix} Command failed`, command.type, error);
            sendResponse({
              ok: false,
              code: 'INTERNAL_ERROR',
              message: errorMessage(error),
            });
          });
      };

      if (command.type === 'START_LISTENING' && typeof command.tabId === 'number') {
        try {
          void chrome.tabs.sendMessage(
            command.tabId,
            { target: 'youtube-content', type: 'PLAY_VIDEO' },
            () => {
              // Ignore missing content script errors so recording always proceeds.
              void chrome.runtime?.lastError;
            },
          );
        } catch {
          // Best-effort only.
        }
      }

      if (
        command.type === 'START_LISTENING' &&
        !command.streamId &&
        typeof command.tabId === 'number' &&
        options.resolveStartListeningStreamId
      ) {
        const resolved = options.resolveStartListeningStreamId(command.tabId);
        if (typeof resolved === 'string') {
          (command as BackgroundCommand & { streamId?: string }).streamId = resolved;
          respond();
          return true;
        }
        void Promise.resolve(resolved)
          .then((streamId) => {
            if (typeof streamId === 'string' && streamId.length > 0) {
              (command as BackgroundCommand & { streamId?: string }).streamId = streamId;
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
      // Content events and offscreen events are fire-and-forget; processing
      // them should never throw back into the sender's message channel.
      void engine.handleRuntimeMessage(message, sender).catch((error: unknown) => {
        console.error(`${logPrefix} Event handling failed`, error);
      });
      return undefined;
    }

    return undefined;
  };
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  // The workspace writes settings straight to chrome.storage.local. Debounce
  // the change event so a burst of writes (API key + defaults) applies once,
  // then let the engine reload settings/adapters without waiting for
  // SETTINGS_UPDATED.
  let settingsReloadTimer: ReturnType<typeof setTimeout> | null = null;
  const onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'local') return;
    if (!changes || !(STORAGE_LOCAL_SETTINGS_KEY in changes)) return;
    if (settingsReloadTimer !== null) clearTimeout(settingsReloadTimer);
    settingsReloadTimer = setTimeout(() => {
      settingsReloadTimer = null;
      void engine.reloadSettingsFromStorage().catch((error: unknown) => {
        console.error(`${logPrefix} Settings reload failed`, error);
      });
    }, 80);
  };
  chrome.storage?.onChanged?.addListener(onStorageChanged);

  const onTabRemoved = (tabId: number): void => {
    void engine.handleTabRemoved(tabId).catch((error: unknown) => {
      console.error(`${logPrefix} Tab removal handling failed`, error);
    });
  };
  const onTabActivated = ({ tabId }: { tabId: number }): void => {
    void engine.handleTabActivated(tabId).catch((error: unknown) => {
      console.error(`${logPrefix} Tab activation handling failed`, error);
    });
  };
  const onTabUpdated = (
    tabId: number,
    changeInfo: chrome.tabs.OnUpdatedInfo,
    tab: chrome.tabs.Tab,
  ): void => {
    if (typeof changeInfo.url === 'string' && !options.ignoreUrlChange?.(changeInfo.url)) {
      void engine.handleTabUrlChanged(tabId, changeInfo.url).catch((error: unknown) => {
        console.error(`${logPrefix} Tab URL handling failed`, error);
      });
    }
    if (typeof changeInfo.audible === 'boolean') {
      void engine.handleTabAudibleChanged(tabId, changeInfo.audible, tab.active).catch((error: unknown) => {
        console.error(`${logPrefix} Tab audibility handling failed`, error);
      });
    }
  };

  try {
    chrome.tabs.onRemoved.addListener(onTabRemoved);
    chrome.tabs.onActivated.addListener(onTabActivated);
    chrome.tabs.onUpdated.addListener(onTabUpdated as Parameters<typeof chrome.tabs.onUpdated.addListener>[0]);
  } catch (error) {
    console.warn(`${logPrefix} Could not attach all tab listeners`, error);
  }

  return {
    dispose(): void {
      if (settingsReloadTimer !== null) clearTimeout(settingsReloadTimer);
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      chrome.storage?.onChanged?.removeListener(onStorageChanged);
      try {
        chrome.tabs.onRemoved.removeListener(onTabRemoved);
        chrome.tabs.onActivated.removeListener(onTabActivated);
        chrome.tabs.onUpdated.removeListener(onTabUpdated as Parameters<typeof chrome.tabs.onUpdated.addListener>[0]);
      } catch {
        // Listener teardown is best-effort.
      }
    },
  };
}
