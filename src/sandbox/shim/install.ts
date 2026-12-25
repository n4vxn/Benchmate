/**
 * A tiny in-page Chrome extension shim.
 *
 * Installed on `globalThis.chrome` BEFORE any real app module is imported, so
 * the actual offscreen recorder, background engine, side panel and workspace
 * run unmodified inside the sandbox page. Nothing here fakes app behaviour: it
 * only provides the browser APIs they expect (messaging, storage, tabs,
 * offscreen document, tabCapture) backed by the real DOM of the page.
 */
import {
  SANDBOX_RUNTIME_ID,
  SANDBOX_TAB_ID,
  SANDBOX_WINDOW_ID,
  getSandboxTabObject,
  sandboxBridge,
} from './bridge';
import { getTabCaptureStream } from './capture-graph';

type RuntimeMessageListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
) => boolean | void | undefined;

type AnyListener = (...args: never[]) => unknown;

interface StorageChangeSet {
  [key: string]: { oldValue?: unknown; newValue?: unknown };
}

interface AreaBacking {
  keys(): string[];
  read(key: string): { found: boolean; value: unknown };
  write(key: string, value: unknown): void;
  remove(key: string): void;
}

const LOCAL_STORAGE_PREFIX = 'ambient-sandbox.storage.local.';
const OFFSCREEN_STREAM_ID = 'sandbox-tab-stream';

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

function cloneJson<T>(value: T): T {
  if (value === undefined) return value;
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function createEvent<T extends AnyListener>() {
  const listeners = new Set<T>();
  return {
    addListener(listener: T): void {
      if (typeof listener === 'function') listeners.add(listener);
    },
    removeListener(listener: T): void {
      listeners.delete(listener);
    },
    hasListener(listener: T): boolean {
      return listeners.has(listener);
    },
    listeners,
    emit(...args: Parameters<T>): void {
      for (const listener of [...listeners]) {
        try {
          (listener as unknown as (...a: unknown[]) => unknown)(...args);
        } catch (error) {
          console.error('[sandbox] chrome event listener failed', error);
        }
      }
    },
  };
}

function baseUrl(): string {
  try {
    return `${window.location.origin}${window.location.pathname.replace(/[^/]*$/, '')}`;
  } catch {
    return '/';
  }
}

function extensionUrl(path: string): string {
  let cleaned = String(path ?? '').replace(/^\/+/, '');
  // "workspace.html#/session/x" is the dashboard: the sandbox carries it as a
  // hash route on sandbox.html so the real workspace router can consume it.
  if (cleaned === 'workspace.html' || cleaned.startsWith('workspace.html#') || cleaned.startsWith('workspace.html?')) {
    cleaned = `sandbox.html${cleaned.slice('workspace.html'.length)}`;
  }
  return `${baseUrl()}${cleaned}`;
}

/* -------------------------------------------------------------------------- */
/* Storage areas (local → localStorage, session → in-memory)                 */
/* -------------------------------------------------------------------------- */

function createLocalBacking(): AreaBacking {
  return {
    keys(): string[] {
      const out: string[] = [];
      try {
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const key = window.localStorage.key(i);
          if (key && key.startsWith(LOCAL_STORAGE_PREFIX)) out.push(key.slice(LOCAL_STORAGE_PREFIX.length));
        }
      } catch {
        // Storage disabled.
      }
      return out;
    },
    read(key: string) {
      try {
        const raw = window.localStorage.getItem(LOCAL_STORAGE_PREFIX + key);
        if (raw === null) return { found: false, value: undefined };
        return { found: true, value: JSON.parse(raw) as unknown };
      } catch {
        return { found: false, value: undefined };
      }
    },
    write(key: string, value: unknown): void {
      try {
        window.localStorage.setItem(LOCAL_STORAGE_PREFIX + key, JSON.stringify(value === undefined ? null : value));
      } catch (error) {
        console.warn('[sandbox] chrome.storage.local write failed', error);
      }
    },
    remove(key: string): void {
      try {
        window.localStorage.removeItem(LOCAL_STORAGE_PREFIX + key);
      } catch {
        // Storage disabled.
      }
    },
  };
}

function createMemoryBacking(): AreaBacking {
  const map = new Map<string, unknown>();
  return {
    keys: () => [...map.keys()],
    read(key: string) {
      if (!map.has(key)) return { found: false, value: undefined };
      return { found: true, value: cloneJson(map.get(key)) };
    },
    write(key: string, value: unknown): void {
      map.set(key, cloneJson(value));
    },
    remove(key: string): void {
      map.delete(key);
    },
  };
}

function resolveGet(backing: AreaBacking, keys: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (keys === null || keys === undefined) {
    for (const key of backing.keys()) {
      const entry = backing.read(key);
      if (entry.found) out[key] = entry.value;
    }
    return out;
  }
  if (typeof keys === 'string') {
    const entry = backing.read(keys);
    if (entry.found) out[keys] = entry.value;
    return out;
  }
  if (Array.isArray(keys)) {
    for (const key of keys) {
      if (typeof key !== 'string') continue;
      const entry = backing.read(key);
      if (entry.found) out[key] = entry.value;
    }
    return out;
  }
  if (typeof keys === 'object') {
    for (const [key, fallback] of Object.entries(keys as Record<string, unknown>)) {
      const entry = backing.read(key);
      out[key] = entry.found ? entry.value : fallback;
    }
    return out;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Install                                                                    */
/* -------------------------------------------------------------------------- */

export function installChromeShim(): void {
  const globalRecord = globalThis as unknown as { chrome?: unknown; __ambientSandboxChrome?: boolean };
  if (globalRecord.__ambientSandboxChrome) return;
  globalRecord.__ambientSandboxChrome = true;

  const runtimeMessageListeners: RuntimeMessageListener[] = [];
  const storageChanged = createEvent<(changes: StorageChangeSet, areaName: string) => void>();
  const focusChanged = createEvent<(windowId: number) => void>();
  const onInstalled = createEvent<(details: { reason: string }) => void>();
  const onStartup = createEvent<() => void>();

  /* ---------------------------- storage.onChanged --------------------------- */

  function fireStorageChanged(changes: StorageChangeSet, areaName: string): void {
    if (Object.keys(changes).length === 0) return;
    for (const listener of [...storageChanged.listeners]) {
      queueMicrotask(() => {
        try {
          listener(cloneJson(changes), areaName);
        } catch (error) {
          console.error('[sandbox] storage.onChanged listener failed', error);
        }
      });
    }
  }

  function createStorageArea(areaName: 'local' | 'session', backing: AreaBacking) {
    return {
      async get(keys?: unknown, callback?: (items: Record<string, unknown>) => void): Promise<Record<string, unknown>> {
        const result = resolveGet(backing, keys);
        if (typeof callback === 'function') {
          queueMicrotask(() => {
            try {
              callback(result);
            } catch (error) {
              console.error('[sandbox] storage.get callback failed', error);
            }
          });
        }
        return result;
      },
      async set(items: Record<string, unknown>, callback?: () => void): Promise<void> {
        const changes: StorageChangeSet = {};
        for (const [key, rawValue] of Object.entries(items ?? {})) {
          if (rawValue === undefined) continue;
          const next = cloneJson(rawValue);
          const before = backing.read(key);
          if (before.found && deepEqual(before.value, next)) continue;
          backing.write(key, next);
          changes[key] = before.found
            ? { oldValue: before.value, newValue: cloneJson(next) }
            : { newValue: cloneJson(next) };
        }
        fireStorageChanged(changes, areaName);
        if (typeof callback === 'function') queueMicrotask(() => callback());
      },
      async remove(keys: string | string[], callback?: () => void): Promise<void> {
        const list = Array.isArray(keys) ? keys : [keys];
        const changes: StorageChangeSet = {};
        for (const key of list) {
          if (typeof key !== 'string') continue;
          const before = backing.read(key);
          if (!before.found) continue;
          backing.remove(key);
          changes[key] = { oldValue: before.value };
        }
        fireStorageChanged(changes, areaName);
        if (typeof callback === 'function') queueMicrotask(() => callback());
      },
      async clear(callback?: () => void): Promise<void> {
        const changes: StorageChangeSet = {};
        for (const key of backing.keys()) {
          const before = backing.read(key);
          if (before.found) changes[key] = { oldValue: before.value };
          backing.remove(key);
        }
        fireStorageChanged(changes, areaName);
        if (typeof callback === 'function') queueMicrotask(() => callback());
      },
    };
  }

  const localArea = createStorageArea('local', createLocalBacking());
  const sessionArea = createStorageArea('session', createMemoryBacking());

  /* ------------------------------- runtime bus ------------------------------ */

  function senderForMessage(message: unknown): chrome.runtime.MessageSender {
    const record = typeof message === 'object' && message !== null ? (message as Record<string, unknown>) : {};
    // Content-script events must arrive with sender.tab so the engine's
    // handleContentEventFromTab knows which tab the observer belongs to.
    if (record.target === 'background' && record.source === 'youtube') {
      return {
        id: SANDBOX_RUNTIME_ID,
        url: sandboxBridge.tab.url,
        tab: getSandboxTabObject(),
      } as chrome.runtime.MessageSender;
    }
    if (record.target === 'background' && record.source === 'offscreen') {
      return {
        id: SANDBOX_RUNTIME_ID,
        url: extensionUrl('offscreen.html'),
      } as chrome.runtime.MessageSender;
    }
    return { id: SANDBOX_RUNTIME_ID } as chrome.runtime.MessageSender;
  }

  function dispatchRuntimeMessage(
    message: unknown,
    sender: chrome.runtime.MessageSender,
  ): Promise<unknown> {
    return new Promise((resolve) => {
      const listenerList = [...runtimeMessageListeners];
      if (listenerList.length === 0) {
        resolve(undefined);
        return;
      }

      let settled = false;
      let pendingAsync = 0;
      let safety: ReturnType<typeof setTimeout> | null = null;

      const settle = (value: unknown): void => {
        if (settled) return;
        settled = true;
        if (safety !== null) clearTimeout(safety);
        resolve(value);
      };
      const sendResponse = (response?: unknown): void => settle(response);

      for (const listener of listenerList) {
        let returned: unknown;
        try {
          returned = listener(message, sender, sendResponse);
        } catch (error) {
          console.error('[sandbox] runtime.onMessage listener failed', error);
          continue;
        }
        if (returned === true) pendingAsync += 1;
      }

      if (pendingAsync > 0) {
        // The real offscreen recorder / background wiring hold the channel open
        // while they work. Guard against a listener that never answers.
        safety = setTimeout(() => settle(undefined), 90_000);
      } else {
        settle(undefined);
      }
    });
  }

  function runtimeSendMessage(message: unknown, callback?: unknown): Promise<unknown> | undefined {
    const promise = dispatchRuntimeMessage(message, senderForMessage(message));
    if (typeof callback === 'function') {
      void promise.then((response) => {
        try {
          (callback as (value: unknown) => void)(response);
        } catch (error) {
          console.error('[sandbox] runtime.sendMessage callback failed', error);
        }
      });
      return undefined;
    }
    return promise;
  }

  /* --------------------------------- tabs ---------------------------------- */

  const tabs = {
    async get(tabId: number, callback?: (tab: chrome.tabs.Tab) => void): Promise<chrome.tabs.Tab> {
      const work = async (): Promise<chrome.tabs.Tab> => {
        if (Number(tabId) !== SANDBOX_TAB_ID) throw new Error(`No tab with id: ${String(tabId)}.`);
        return getSandboxTabObject();
      };
      const promise = work();
      if (typeof callback === 'function') {
        void promise.then((tab) => callback(tab)).catch(() => callback(undefined as unknown as chrome.tabs.Tab));
        return promise;
      }
      return promise;
    },
    async query(queryInfo?: chrome.tabs.QueryInfo, callback?: (tabs: chrome.tabs.Tab[]) => void): Promise<chrome.tabs.Tab[]> {
      const work = async (): Promise<chrome.tabs.Tab[]> => {
        // URL-pattern queries (used for YouTube-only arbitration) must not
        // match the dummy TubeLab tab, so the generic capture is never stolen.
        if (queryInfo && (queryInfo as { url?: unknown }).url) return [];
        return [getSandboxTabObject()];
      };
      const promise = work();
      if (typeof callback === 'function') void promise.then(callback);
      return promise;
    },
    async create(
      props: { url?: string; active?: boolean } = {},
      callback?: (tab: chrome.tabs.Tab) => void,
    ): Promise<chrome.tabs.Tab> {
      const work = async (): Promise<chrome.tabs.Tab> => {
        const raw = typeof props?.url === 'string' ? props.url : '';
        const hashIndex = raw.indexOf('#');
        let hash = hashIndex >= 0 ? raw.slice(hashIndex) : '';
        if (!hash || hash === '#' || hash === '#/' || hash === '#/library') hash = '#/library';
        try {
          sandboxBridge.openDashboard?.(hash);
        } catch (error) {
          console.error('[sandbox] openDashboard failed', error);
        }
        return getSandboxTabObject();
      };
      const promise = work();
      if (typeof callback === 'function') void promise.then(callback);
      return promise;
    },
    sendMessage(tabId: number, message: unknown, callback?: (response: unknown) => void): Promise<unknown> | undefined {
      const work = async (): Promise<unknown> => {
        if (Number(tabId) !== SANDBOX_TAB_ID) {
          throw new Error('Could not establish connection. Receiving end does not exist.');
        }
        const handler = sandboxBridge.sendToContent;
        if (!handler) {
          throw new Error('Could not establish connection. Receiving end does not exist.');
        }
        return handler(message);
      };
      const promise = work();
      if (typeof callback === 'function') {
        void promise.then(
          (response) => {
            try {
              callback(response);
            } catch (error) {
              console.error('[sandbox] tabs.sendMessage callback failed', error);
            }
          },
          (error: unknown) => {
            console.warn('[sandbox] tabs.sendMessage failed', error);
            try {
              callback(undefined);
            } catch {
              // ignore
            }
          },
        );
        return undefined;
      }
      return promise;
    },
    async captureVisibleTab(windowIdOrOptions?: unknown, maybeOptions?: unknown): Promise<string> {
      const options = (
        typeof windowIdOrOptions === 'object' && windowIdOrOptions !== null ? windowIdOrOptions : maybeOptions
      ) as { quality?: number } | undefined;
      const rawQuality = typeof options?.quality === 'number' && Number.isFinite(options.quality) ? options.quality : 72;
      // Chrome reports quality on a 0–100 scale; canvas expects 0–1.
      const quality = Math.min(1, Math.max(0.1, rawQuality > 1 ? rawQuality / 100 : rawQuality));
      const video = sandboxBridge.tab.video;
      if (!video) throw new Error('Sandbox: no active video element to capture.');
      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
        throw new Error('Sandbox: the video frame is not ready yet.');
      }
      const scale = Math.min(1, 1280 / video.videoWidth);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('Sandbox: could not create a 2D canvas context.');
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      try {
        return canvas.toDataURL('image/jpeg', quality);
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    },
    onUpdated: {
      addListener: (listener: (tabId: number, changeInfo: unknown, tab: chrome.tabs.Tab) => void) =>
        sandboxBridge.tabUpdatedListeners.add(
          listener as unknown as (tabId: number, changeInfo: { url?: string; title?: string; audible?: boolean }, tab: chrome.tabs.Tab) => void,
        ),
      removeListener: (listener: (tabId: number, changeInfo: unknown, tab: chrome.tabs.Tab) => void) =>
        sandboxBridge.tabUpdatedListeners.delete(
          listener as unknown as (tabId: number, changeInfo: { url?: string; title?: string; audible?: boolean }, tab: chrome.tabs.Tab) => void,
        ),
      hasListener: (listener: (tabId: number, changeInfo: unknown, tab: chrome.tabs.Tab) => void) =>
        sandboxBridge.tabUpdatedListeners.has(
          listener as unknown as (tabId: number, changeInfo: { url?: string; title?: string; audible?: boolean }, tab: chrome.tabs.Tab) => void,
        ),
    },
    onActivated: {
      addListener: (listener: (info: { tabId: number; windowId: number }) => void) =>
        sandboxBridge.tabActivatedListeners.add(listener),
      removeListener: (listener: (info: { tabId: number; windowId: number }) => void) =>
        sandboxBridge.tabActivatedListeners.delete(listener),
      hasListener: (listener: (info: { tabId: number; windowId: number }) => void) =>
        sandboxBridge.tabActivatedListeners.has(listener),
    },
    onRemoved: {
      addListener: (listener: (tabId: number) => void) => sandboxBridge.tabRemovedListeners.add(listener),
      removeListener: (listener: (tabId: number) => void) => sandboxBridge.tabRemovedListeners.delete(listener),
      hasListener: (listener: (tabId: number) => void) => sandboxBridge.tabRemovedListeners.has(listener),
    },
  };

  /* -------------------------------- runtime -------------------------------- */

  const runtime = {
    id: SANDBOX_RUNTIME_ID,
    lastError: undefined as { message?: string } | undefined,
    getURL: (path: string): string => extensionUrl(path),
    getManifest: () => ({ version: '0.1.0-sandbox', name: 'Ambient Notes (sandbox)' }),
    sendMessage: runtimeSendMessage,
    onMessage: {
      addListener: (listener: RuntimeMessageListener): void => {
        if (typeof listener === 'function' && !runtimeMessageListeners.includes(listener)) {
          runtimeMessageListeners.push(listener);
        }
      },
      removeListener: (listener: RuntimeMessageListener): void => {
        const index = runtimeMessageListeners.indexOf(listener);
        if (index >= 0) runtimeMessageListeners.splice(index, 1);
      },
      hasListener: (listener: RuntimeMessageListener): boolean => runtimeMessageListeners.includes(listener),
    },
    onInstalled,
    onStartup,
    async getContexts(filter?: { contextTypes?: string[] }): Promise<Array<Record<string, unknown>>> {
      if (!sandboxBridge.offscreenExists) return [];
      const wanted = filter?.contextTypes;
      if (Array.isArray(wanted) && wanted.length > 0 && !wanted.includes('OFFSCREEN_DOCUMENT')) return [];
      return [
        {
          contextType: 'OFFSCREEN_DOCUMENT',
          documentUrl: extensionUrl('offscreen.html'),
          documentLifecycle: 'active',
          frameId: -1,
          incognito: false,
          tabId: -1,
          windowId: -1,
        },
      ];
    },
    ContextType: {
      TAB: 'TAB',
      POPUP: 'POPUP',
      BACKGROUND: 'BACKGROUND',
      OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT',
      SIDE_PANEL: 'SIDE_PANEL',
    },
  };

  /* ------------------------- offscreen / tabCapture ------------------------- */

  const offscreen = {
    Reason: {
      USER_MEDIA: 'USER_MEDIA',
      AUDIO_PLAYBACK: 'AUDIO_PLAYBACK',
    },
    async createDocument(_options?: unknown): Promise<void> {
      sandboxBridge.offscreenExists = true;
    },
    async closeDocument(): Promise<void> {
      sandboxBridge.offscreenExists = false;
    },
    async hasDocument(): Promise<boolean> {
      return sandboxBridge.offscreenExists;
    },
  };

  const tabCapture = {
    getMediaStreamId(optionsOrCallback?: unknown, callback?: (streamId: string) => void): Promise<string> | undefined {
      const cb =
        typeof optionsOrCallback === 'function' ? (optionsOrCallback as (streamId: string) => void) : callback;
      if (typeof cb === 'function') {
        // Callback form (used by the side panel inside the click gesture).
        // chrome.runtime.lastError stays undefined: the capture always succeeds.
        queueMicrotask(() => {
          runtime.lastError = undefined;
          try {
            cb(OFFSCREEN_STREAM_ID);
          } catch (error) {
            console.error('[sandbox] tabCapture callback failed', error);
          }
        });
        return undefined;
      }
      return Promise.resolve(OFFSCREEN_STREAM_ID);
    },
    getCapturedTabs: async () => [],
  };

  const scripting = {
    async executeScript(_injection?: unknown): Promise<unknown[]> {
      // The content observer is already wired in this page (content-bridge.ts).
      return [];
    },
  };

  const windows = {
    WINDOW_ID_NONE: -1,
    WINDOW_ID_CURRENT: -2,
    onFocusChanged: focusChanged,
    async getCurrent(): Promise<Record<string, unknown>> {
      return { id: SANDBOX_WINDOW_ID, focused: true, type: 'normal' };
    },
    async getLastFocused(): Promise<Record<string, unknown>> {
      return { id: SANDBOX_WINDOW_ID, focused: true, type: 'normal' };
    },
  };

  const sidePanel = {
    async setPanelBehavior(_behavior?: unknown): Promise<void> {
      /* no-op: the sandbox host owns the drawer */
    },
    async open(_options?: unknown): Promise<void> {
      /* no-op */
    },
    async setOptions(_options?: unknown): Promise<void> {
      /* no-op */
    },
    async getOptions(_options?: unknown): Promise<Record<string, unknown>> {
      return { enabled: true };
    },
  };

  const shim = {
    runtime,
    storage: {
      local: localArea,
      session: sessionArea,
      sync: createStorageArea('local', createMemoryBacking()),
      onChanged: storageChanged,
    },
    tabs,
    windows,
    offscreen,
    tabCapture,
    scripting,
    sidePanel,
  };

  globalRecord.chrome = shim;
  // eslint-disable-next-line no-console
  console.info('[sandbox] Chrome extension shim installed');

  /* ----------------------- getUserMedia("tab") patch ----------------------- */

  patchTabCaptureGetUserMedia();
}

function isTabCaptureConstraints(constraints: unknown): boolean {
  if (!constraints || typeof constraints !== 'object') return false;
  const audio = (constraints as { audio?: unknown }).audio;
  if (!audio || typeof audio !== 'object') return false;
  const mandatory = (audio as { mandatory?: unknown }).mandatory;
  if (!mandatory || typeof mandatory !== 'object') return false;
  return (mandatory as { chromeMediaSource?: unknown }).chromeMediaSource === 'tab';
}

function patchTabCaptureGetUserMedia(): void {
  const nav = navigator as Navigator & { mediaDevices?: MediaDevices };
  if (!nav.mediaDevices) {
    // Extremely defensive: non-secure preview contexts have no mediaDevices.
    try {
      Object.defineProperty(nav, 'mediaDevices', { value: {}, configurable: true });
    } catch {
      return;
    }
  }
  const mediaDevices = nav.mediaDevices;
  if (!mediaDevices) return;
  const original =
    typeof mediaDevices.getUserMedia === 'function' ? mediaDevices.getUserMedia.bind(mediaDevices) : null;

  mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints): Promise<MediaStream> => {
    if (isTabCaptureConstraints(constraints)) {
      // The real AudioCaptureController asks for the tab's audio; hand it the
      // live Web Audio capture of the dummy page's <video>.
      return getTabCaptureStream();
    }
    if (!original) throw new Error('getUserMedia is not available in this browser.');
    return original(constraints);
  };
}

export { SANDBOX_TAB_ID, SANDBOX_WINDOW_ID };
