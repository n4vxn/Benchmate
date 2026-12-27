/**
 * Shared state between the sandbox host (the dummy TubeLab page) and the
 * Chrome-extension shim. Nothing here depends on the real app; the shim reads
 * it to answer `chrome.tabs.*` questions and the host writes to it whenever the
 * dummy page navigates or a <video> starts/stops playing.
 */

export const SANDBOX_TAB_ID = 1;
export const SANDBOX_WINDOW_ID = 1;
export const SANDBOX_RUNTIME_ID = 'ambient-notes-sandbox';
export const SANDBOX_HOME_URL = 'https://tubelab.demo/';

/** True for the dummy TubeLab watch page (`https://tubelab.demo/watch?v=...`). */
export function isSandboxVideoUrl(rawUrl: string | undefined | null): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
  try {
    const url = new URL(rawUrl);
    return url.origin === 'https://tubelab.demo' && url.pathname === '/watch' && url.searchParams.has('v');
  } catch {
    return false;
  }
}

export interface SandboxTabChangeInfo {
  url?: string;
  title?: string;
  audible?: boolean;
}

export type SandboxTabUpdatedListener = (
  tabId: number,
  changeInfo: SandboxTabChangeInfo,
  tab: chrome.tabs.Tab,
) => void;

export type SandboxTabActivatedListener = (info: { tabId: number; windowId: number }) => void;
export type SandboxTabRemovedListener = (tabId: number) => void;

export interface SandboxBridgeState {
  /** The fake browser tab the "extension" is attached to. */
  tab: {
    id: number;
    url: string;
    title: string;
    playing: boolean;
    video: HTMLVideoElement | null;
  };
  /** True between chrome.offscreen.createDocument() and closeDocument(). */
  offscreenExists: boolean;
  /** Called by the shim when the app asks for the workspace (chrome.tabs.create). */
  openDashboard: ((hash: string) => void) | null;
  /** Content-script command handler registered by the sandbox content bridge. */
  sendToContent: ((message: unknown) => unknown) | null;
  tabUpdatedListeners: Set<SandboxTabUpdatedListener>;
  tabActivatedListeners: Set<SandboxTabActivatedListener>;
  tabRemovedListeners: Set<SandboxTabRemovedListener>;
}

export const sandboxBridge: SandboxBridgeState = {
  tab: {
    id: SANDBOX_TAB_ID,
    url: SANDBOX_HOME_URL,
    title: 'TubeLab — Learn something new in a minute',
    playing: false,
    video: null,
  },
  offscreenExists: false,
  openDashboard: null,
  sendToContent: null,
  tabUpdatedListeners: new Set(),
  tabActivatedListeners: new Set(),
  tabRemovedListeners: new Set(),
};

/** A chrome.tabs.Tab-shaped snapshot of the fake TubeLab tab. */
export function getSandboxTabObject(): chrome.tabs.Tab {
  const tab = sandboxBridge.tab;
  return {
    id: tab.id,
    index: 0,
    windowId: SANDBOX_WINDOW_ID,
    active: true,
    highlighted: true,
    selected: true,
    pinned: false,
    incognito: false,
    discarded: false,
    autoDiscardable: false,
    groupId: -1,
    url: tab.url,
    title: tab.title,
    audible: tab.playing,
    status: 'complete',
  } as chrome.tabs.Tab;
}

/**
 * Host → shim: update the fake tab and fire chrome.tabs.onUpdated with only
 * the fields that actually changed (mirrors Chrome's changeInfo).
 */
export function updateSandboxTab(patch: { url?: string; title?: string; playing?: boolean }): void {
  const tab = sandboxBridge.tab;
  const changeInfo: SandboxTabChangeInfo = {};
  if (typeof patch.url === 'string' && patch.url !== tab.url) {
    tab.url = patch.url;
    changeInfo.url = patch.url;
  }
  if (typeof patch.title === 'string' && patch.title !== tab.title) {
    tab.title = patch.title;
    changeInfo.title = patch.title;
  }
  if (typeof patch.playing === 'boolean' && patch.playing !== tab.playing) {
    tab.playing = patch.playing;
    changeInfo.audible = patch.playing;
  }
  if (Object.keys(changeInfo).length === 0) return;
  const snapshot = getSandboxTabObject();
  for (const listener of [...sandboxBridge.tabUpdatedListeners]) {
    try {
      listener(tab.id, changeInfo, snapshot);
    } catch (error) {
      console.error('[sandbox] tabs.onUpdated listener failed', error);
    }
  }
}

/** Host → shim: announce that the dummy tab became the active tab. */
export function activateSandboxTab(): void {
  for (const listener of [...sandboxBridge.tabActivatedListeners]) {
    try {
      listener({ tabId: sandboxBridge.tab.id, windowId: SANDBOX_WINDOW_ID });
    } catch (error) {
      console.error('[sandbox] tabs.onActivated listener failed', error);
    }
  }
}
