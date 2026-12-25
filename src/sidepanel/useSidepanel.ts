/**
 * All chrome-side state for the side panel: active tab, live engine snapshot,
 * library and command busy flags. Components stay presentational; transient
 * feedback is delivered through sonner.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  subscribeSettings,
  type AppSettings,
} from '../shared/settings';
import { STORAGE_LOCAL_SETTINGS_KEY } from '../shared/constants';
import type { BackgroundCommand, CommandResult, EngineSnapshot, LibraryData, TranscriptMode } from '../shared/types';
import { errorMessage, isRecord } from '../shared/ui-utils';
import { loadRecentSessions, seedDemoLibrary } from '@/workspace/data';
import {
  audioHandlingToastLabel,
  formatFailure,
  hasChromeRuntime,
  isAttachedHere,
  isEngineSnapshot,
  isCapturableTabUrl,
  isLibraryData,
  openWorkspaceSafe,
  parseTab,
  requestTabCaptureStreamId,
  sendCommand,
  type CurrentTab,
} from './lib';

export type PrimaryBusy = 'start' | 'stop' | null;

type BusyKey = 'frame' | 'generate' | 'cancel';
type CommandFailure = Extract<CommandResult<unknown>, { ok: false }>;

export interface SidepanelController {
  tab: CurrentTab | null;
  snapshot: EngineSnapshot | null;
  clockOffset: number;
  library: LibraryData | null;
  libraryLoading: boolean;
  libraryError: string | null;
  primaryBusy: PrimaryBusy;
  frameBusy: boolean;
  generateBusy: boolean;
  cancelBusy: boolean;
  settings: AppSettings | null;
  settingsLoaded: boolean;
  onboardingVisible: boolean;
  demoBusy: boolean;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings | null>;
  onPrimary: () => void;
  onCaptureFrame: () => void;
  onGenerateNow: () => void;
  onCancelPendingFlush: () => void;
  onRefreshLibrary: () => void;
  onSetAudioMode: (mode: TranscriptMode) => void;
  onSetNoteLanguage: (code: string) => void;
  onTryDemo: () => void;
}

interface SnapshotView {
  snapshot: EngineSnapshot;
  clockOffset: number;
}

const LOG_PREFIX = '[Ambient Notes]';
const DEMO_DISMISS_KEY = 'ambient-notes.onboarding.demoDismissed';

function readDemoDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(DEMO_DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

function isSettingsStorageChange(changes: Record<string, chrome.storage.StorageChange>, areaName: string): boolean {
  return areaName === 'local' && Object.prototype.hasOwnProperty.call(changes, STORAGE_LOCAL_SETTINGS_KEY);
}

export function useSidepanel(): SidepanelController {
  /* ------------------------------ React state ----------------------------- */

  const [tab, setTab] = useState<CurrentTab | null>(null);
  const [snapshotView, setSnapshotView] = useState<SnapshotView | null>(null);
  const [library, setLibrary] = useState<LibraryData | null>(null);
  const [libraryLoading, setLibraryLoading] = useState(true);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [primaryBusy, setPrimaryBusy] = useState<PrimaryBusy>(null);
  const [busy, setBusy] = useState<Record<BusyKey, boolean>>({ frame: false, generate: false, cancel: false });
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoDismissed, setDemoDismissedState] = useState<boolean>(() => readDemoDismissed());

  /* --------------------------- Mutable mirrors ---------------------------- */

  const tabRef = useRef<CurrentTab | null>(null);
  const snapshotViewRef = useRef<SnapshotView | null>(null);
  const tabInitialisedRef = useRef(false);
  const primaryBusyRef = useRef(false);
  const busyRef = useRef<Record<BusyKey, boolean>>({ frame: false, generate: false, cancel: false });
  const demoBusyRef = useRef(false);
  const demoDismissedRef = useRef(demoDismissed);

  const setDemoDismissed = useCallback((value: boolean) => {
    demoDismissedRef.current = value;
    setDemoDismissedState(value);
    try {
      if (value) window.sessionStorage.setItem(DEMO_DISMISS_KEY, '1');
      else window.sessionStorage.removeItem(DEMO_DISMISS_KEY);
    } catch {
      // sessionStorage unavailable: dismissal still holds for this React tree.
    }
  }, []);

  /* Request tickets: a response is applied only while it is the freshest one. */
  const stateTicketSeq = useRef(0);
  const stateAppliedTicket = useRef(0);
  const tabTicketSeq = useRef(0);
  const tabAppliedTicket = useRef(0);
  const libraryTicketSeq = useRef(0);

  const libraryTimerRef = useRef<number | null>(null);
  const observedNoteRef = useRef<{ sessionId: string; version: number; noteCount: number } | null>(null);

  /* ------------------------------- Feedback ------------------------------- */

  const reportFailure = useCallback((prefix: string, result: CommandFailure) => {
    const text = `${prefix}: ${formatFailure(result)}`;
    console.error(LOG_PREFIX, text);
    toast.error(text, { id: `sp-error|${text}`, duration: 7000 });
  }, []);

  /* -------------------------------- Library ------------------------------- */

  const fetchLibrary = useCallback(async () => {
    const ticket = (libraryTicketSeq.current += 1);
    setLibraryLoading(true);
    setLibraryError(null);

    const result = await sendCommand<LibraryData>({ target: 'background', type: 'GET_LIBRARY' });
    if (ticket !== libraryTicketSeq.current) return; // superseded by a newer request

    setLibraryLoading(false);
    if (!result.ok) {
      const failure = formatFailure(result);
      setLibraryError(failure);
      const text = `Could not load library: ${failure}`;
      console.error(LOG_PREFIX, text);
      toast.error(text, { id: `sp-error|${text}`, duration: 7000 });
      return;
    }
    if (!isLibraryData(result.data)) {
      const text = 'Unexpected library response from the background service worker';
      setLibraryError(text);
      console.error(LOG_PREFIX, text);
      toast.error(text, { id: `sp-error|${text}`, duration: 7000 });
      return;
    }
    setLibrary(result.data);
    setLibraryError(null);
  }, []);

  const scheduleLibraryRefresh = useCallback(
    (delay = 250) => {
      if (libraryTimerRef.current !== null) window.clearTimeout(libraryTimerRef.current);
      libraryTimerRef.current = window.setTimeout(() => {
        libraryTimerRef.current = null;
        void fetchLibrary();
      }, delay);
    },
    [fetchLibrary],
  );

  /* --------------------------- Engine snapshot ---------------------------- */

  const applySnapshot = useCallback(
    (snapshot: EngineSnapshot) => {
      const previous = snapshotViewRef.current?.snapshot ?? null;
      const nextView: SnapshotView = { snapshot, clockOffset: snapshot.serverTime - Date.now() };
      snapshotViewRef.current = nextView;
      setSnapshotView(nextView);

      const rt = snapshot.runtime;
      const previousRt = previous?.runtime ?? null;

      // A new note (or extra note) for the session we are already observing.
      if (rt.sessionId !== null) {
        const version = rt.latestNoteVersion ?? 0;
        const noteCount = rt.noteCount;
        const observed = observedNoteRef.current;
        const sameSession = observed !== null && observed.sessionId === rt.sessionId;
        if (sameSession && (version > observed.version || noteCount > observed.noteCount)) {
          scheduleLibraryRefresh(250);
        }
        if (!sameSession || version > observed.version || noteCount > observed.noteCount) {
          observedNoteRef.current = { sessionId: rt.sessionId, version, noteCount };
        }
      }

      // The engine just finished a draft: the library row's note version changed.
      if (rt.state === 'SAVED' && previousRt?.state !== 'SAVED') scheduleLibraryRefresh(250);

      // Capture just detached (Stop & Save, tab closed, track ended, …).
      if (previousRt && previousRt.captureAttached && !rt.captureAttached) scheduleLibraryRefresh(200);
    },
    [scheduleLibraryRefresh],
  );

  const applySnapshotWithTicket = useCallback(
    (snapshot: EngineSnapshot, ticket: number) => {
      if (ticket <= stateAppliedTicket.current) return;
      stateAppliedTicket.current = ticket;
      applySnapshot(snapshot);
    },
    [applySnapshot],
  );

  const fetchEngineState = useCallback(
    async (tabId: number | null) => {
      const ticket = (stateTicketSeq.current += 1);
      const command: BackgroundCommand =
        tabId !== null
          ? { target: 'background', type: 'GET_ENGINE_STATE', tabId }
          : { target: 'background', type: 'GET_ENGINE_STATE' };
      const result = await sendCommand<EngineSnapshot>(command);
      if (ticket <= stateAppliedTicket.current) return;

      if (result.ok) {
        if (isEngineSnapshot(result.data)) applySnapshotWithTicket(result.data, ticket);
        else console.error(LOG_PREFIX, 'Engine state response from the background was malformed');
        return;
      }
      // Only the newest request reports its failure (older ones were superseded).
      if (ticket !== stateTicketSeq.current) return;
      reportFailure('Could not refresh engine state', result);
    },
    [applySnapshotWithTicket, reportFailure],
  );

  /* ------------------------------- Settings ------------------------------- */

  const applySettings = useCallback(
    (incoming: AppSettings) => {
      setSettings(incoming);
      setSettingsLoaded(true);
      // A stored key means onboarding is done; forget any demo dismissal so clearing
      // the key later (Workspace → Settings) brings onboarding back.
      if (incoming.apiKey.trim() !== '' && demoDismissedRef.current) setDemoDismissed(false);
    },
    [setDemoDismissed],
  );

  useEffect(() => {
    let cancelled = false;
    const apply = (incoming: AppSettings): void => {
      if (!cancelled) applySettings(incoming);
    };

    void loadSettings()
      .then(apply)
      .catch((error) => {
        console.error(LOG_PREFIX, `Could not load settings: ${errorMessage(error)}`);
        apply({ ...DEFAULT_SETTINGS });
      });

    const unsubscribe = subscribeSettings(apply);

    const onStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ): void => {
      if (!isSettingsStorageChange(changes, areaName)) return;
      void loadSettings()
        .then(apply)
        .catch((error) => console.error(LOG_PREFIX, `Could not reload settings: ${errorMessage(error)}`));
    };

    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.addListener(onStorageChanged);
      }
    } catch (error) {
      console.warn(LOG_PREFIX, `Settings storage listener unavailable: ${errorMessage(error)}`);
    }

    return () => {
      cancelled = true;
      unsubscribe();
      try {
        chrome.storage.onChanged.removeListener(onStorageChanged);
      } catch {
        // Extension context went away — nothing left to detach.
      }
    };
  }, [applySettings]);

  const updateSettings = useCallback(
    async (patch: Partial<AppSettings>): Promise<AppSettings | null> => {
      let next: AppSettings;
      try {
        next = await saveSettings(patch);
      } catch (error) {
        const text = `Could not save settings: ${errorMessage(error)}`;
        console.error(LOG_PREFIX, text);
        toast.error(text, { id: `sp-error|${text}`, duration: 7000 });
        return null;
      }
      applySettings(next);

      if (hasChromeRuntime()) {
        const ticket = (stateTicketSeq.current += 1);
        const result = await sendCommand<EngineSnapshot>({
          target: 'background',
          type: 'SETTINGS_UPDATED',
          settings: next,
        });
        if (result.ok) {
          if (isEngineSnapshot(result.data)) applySnapshotWithTicket(result.data, ticket);
        } else {
          reportFailure('Settings saved locally, but the engine could not be updated', result);
        }
      }
      return next;
    },
    [applySettings, applySnapshotWithTicket, reportFailure],
  );

  const applySessionOptions = useCallback(
    async (patch: {
      transcriptMode?: TranscriptMode;
      noteLanguage?: string;
      inputLanguageOverride?: 'auto';
    }): Promise<void> => {
      if (!hasChromeRuntime()) return;
      const rt = snapshotViewRef.current?.snapshot.runtime ?? null;
      const sessionId = rt?.sessionId ?? null;
      if (!rt || sessionId === null || !rt.captureAttached) return;

      const ticket = (stateTicketSeq.current += 1);
      const result = await sendCommand<EngineSnapshot>({
        target: 'background',
        type: 'SET_SESSION_OPTIONS',
        sessionId,
        patch,
      });
      if (!result.ok) {
        reportFailure('Could not update this session’s options', result);
        return;
      }
      if (isEngineSnapshot(result.data)) applySnapshotWithTicket(result.data, ticket);
    },
    [applySnapshotWithTicket, reportFailure],
  );

  const setAudioMode = useCallback(
    async (mode: TranscriptMode): Promise<void> => {
      const next = await updateSettings({ defaultInputLanguage: 'auto', defaultTranscriptMode: mode });
      if (!next) return;
      toast.success(`Audio handling: ${audioHandlingToastLabel(mode)}`, {
        id: `sp-success|audio-${mode}`,
        duration: 3200,
      });
      await applySessionOptions({ transcriptMode: mode, inputLanguageOverride: 'auto' });
    },
    [applySessionOptions, updateSettings],
  );

  const setNoteLanguage = useCallback(
    async (code: string): Promise<void> => {
      const next = await updateSettings({ defaultNoteLanguage: code });
      if (!next) return;
      await applySessionOptions({ noteLanguage: next.defaultNoteLanguage });
    },
    [applySessionOptions, updateSettings],
  );

  /* ----------------------------- Current tab ------------------------------ */

  const refreshCurrentTab = useCallback(
    async (force = false): Promise<void> => {
      const ticket = (tabTicketSeq.current += 1);
      let tabs: chrome.tabs.Tab[];
      try {
        tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      } catch (error) {
        if (ticket <= tabAppliedTicket.current) return;
        tabAppliedTicket.current = ticket;
        const text = `Could not read the active tab: ${errorMessage(error)}`;
        console.error(LOG_PREFIX, text);
        if (!tabInitialisedRef.current) toast.error(text, { id: `sp-error|${text}`, duration: 7000 });
        const unknownTab: CurrentTab = { id: null, url: undefined, title: undefined };
        tabRef.current = unknownTab;
        setTab(unknownTab);
        return;
      }
      if (ticket <= tabAppliedTicket.current) return;
      tabAppliedTicket.current = ticket;

      const parsed = parseTab(tabs[0]);
      const previous = tabRef.current;
      const changed =
        previous === null ||
        parsed.id !== previous.id ||
        (parsed.url ?? '') !== (previous.url ?? '') ||
        (parsed.title ?? '') !== (previous.title ?? '');

      tabRef.current = parsed;
      setTab(parsed);

      const firstRun = !tabInitialisedRef.current;
      tabInitialisedRef.current = true;
      if (!changed && !firstRun && !force) return;
      await fetchEngineState(parsed.id);
    },
    [fetchEngineState],
  );

  const handleTabUpdated = useCallback(
    (tabId: number, changeInfo: chrome.tabs.OnUpdatedInfo, updated: chrome.tabs.Tab): void => {
      const current = tabRef.current;
      if (!current || current.id === null || tabId !== current.id) return;
      if (changeInfo.url === undefined && changeInfo.title === undefined) return;

      const url = changeInfo.url ?? updated.url ?? current.url;
      const title = changeInfo.title ?? updated.title ?? current.title;
      const urlChanged = (url ?? '') !== (current.url ?? '');
      const titleChanged = (title ?? '') !== (current.title ?? '');
      if (!urlChanged && !titleChanged) return;

      const next: CurrentTab = { id: current.id, url, title };
      tabRef.current = next;
      setTab(next);
      if (urlChanged) void fetchEngineState(current.id);
    },
    [fetchEngineState],
  );

  /* ------------------------------- Commands ------------------------------- */

  const setBusyFlag = useCallback((key: BusyKey, value: boolean) => {
    busyRef.current[key] = value;
    setBusy((current) => ({ ...current, [key]: value }));
  }, []);

  const startListening = useCallback(async () => {
    const current = tabRef.current;
    const tabId = current?.id ?? null;
    if (tabId === null) {
      toast.error('No active tab to capture.', { id: 'sp-error|No active tab to capture.' });
      return;
    }
    if (!isCapturableTabUrl(current?.url)) {
      toast.error('Open a video page (YouTube or another site) to start listening.', {
        id: 'sp-error|Open a video page (YouTube or another site) to start listening.',
      });
      return;
    }
    if (primaryBusyRef.current) return;

    primaryBusyRef.current = true;
    setPrimaryBusy('start');
    try {
      let ticket = (stateTicketSeq.current += 1);
      let result = await sendCommand<EngineSnapshot>({ target: 'background', type: 'START_LISTENING', tabId });

      if (!result.ok && result.code === 'GESTURE_REQUIRED') {
        // The background could not use the click gesture: obtain the tabCapture
        // stream id here, while the gesture is still active, and retry once.
        console.info(LOG_PREFIX, 'Background asked for a tabCapture stream id; requesting it from the panel');
        let streamId: string;
        try {
          streamId = await requestTabCaptureStreamId(tabId);
        } catch (error) {
          const text = `Could not access this tab’s audio: ${errorMessage(error)}`;
          console.error(LOG_PREFIX, text);
          toast.error(text, { id: `sp-error|${text}`, duration: 7000 });
          return;
        }
        ticket = (stateTicketSeq.current += 1);
        result = await sendCommand<EngineSnapshot>({
          target: 'background',
          type: 'START_LISTENING',
          tabId,
          streamId,
        });
      }

      if (!result.ok) {
        reportFailure('Could not start listening', result);
        return;
      }
      if (isEngineSnapshot(result.data)) applySnapshotWithTicket(result.data, ticket);
      if (result.data.runtime.state === 'ARMED') {
        toast.info('Ready on this tab. Press play on the video to start catching audio.', {
          id: 'sp-info|Ready on this tab. Press play on the video to start catching audio.',
          duration: 5200,
        });
      } else {
        toast.success('Listening on this tab. Audio and frames are captured in the background.', {
          id: 'sp-success|Listening on this tab. Audio and frames are captured in the background.',
          duration: 5200,
        });
      }
      scheduleLibraryRefresh(400);
    } finally {
      primaryBusyRef.current = false;
      setPrimaryBusy(null);
    }
  }, [applySnapshotWithTicket, reportFailure, scheduleLibraryRefresh]);

  const stopListening = useCallback(async () => {
    const tabId = tabRef.current?.id ?? null;
    if (tabId === null || primaryBusyRef.current) return;

    primaryBusyRef.current = true;
    setPrimaryBusy('stop');
    try {
      const ticket = (stateTicketSeq.current += 1);
      const result = await sendCommand<EngineSnapshot>({ target: 'background', type: 'STOP_LISTENING', tabId });
      if (!result.ok) {
        reportFailure('Could not stop capture', result);
        return;
      }
      if (isEngineSnapshot(result.data)) applySnapshotWithTicket(result.data, ticket);
      toast.success('Capture stopped. The session is saved in your library.', {
        id: 'sp-success|Capture stopped. The session is saved in your library.',
        duration: 5200,
      });
      scheduleLibraryRefresh(150);
    } finally {
      primaryBusyRef.current = false;
      setPrimaryBusy(null);
    }
  }, [applySnapshotWithTicket, reportFailure, scheduleLibraryRefresh]);

  const handlePrimary = useCallback(() => {
    if (primaryBusyRef.current) return;
    const rt = snapshotViewRef.current?.snapshot.runtime ?? null;
    if (isAttachedHere(rt, tabRef.current?.id ?? null)) void stopListening();
    else void startListening();
  }, [startListening, stopListening]);

  const generateNow = useCallback(async () => {
    const tabId = tabRef.current?.id ?? null;
    const rt = snapshotViewRef.current?.snapshot.runtime ?? null;
    if (tabId === null || !isAttachedHere(rt, tabId) || busyRef.current.generate) return;

    setBusyFlag('generate', true);
    try {
      const ticket = (stateTicketSeq.current += 1);
      const result = await sendCommand<EngineSnapshot>({ target: 'background', type: 'GENERATE_NOW', tabId });
      if (!result.ok) {
        reportFailure('Could not generate a note', result);
        return;
      }
      if (isEngineSnapshot(result.data)) applySnapshotWithTicket(result.data, ticket);
      if (result.data.runtime.state === 'GENERATING') {
        toast.info('Drafting a note from the buffered audio…', {
          id: 'sp-info|Drafting a note from the buffered audio…',
          duration: 5200,
        });
      } else {
        toast.success('Note generated.', { id: 'sp-success|Note generated.', duration: 5200 });
      }
      scheduleLibraryRefresh(250);
    } finally {
      setBusyFlag('generate', false);
    }
  }, [applySnapshotWithTicket, reportFailure, scheduleLibraryRefresh, setBusyFlag]);

  const captureFrameNow = useCallback(async () => {
    const tabId = tabRef.current?.id ?? null;
    const rt = snapshotViewRef.current?.snapshot.runtime ?? null;
    if (tabId === null || !isAttachedHere(rt, tabId) || busyRef.current.frame) return;

    setBusyFlag('frame', true);
    try {
      const ticket = (stateTicketSeq.current += 1);
      const result = await sendCommand<EngineSnapshot>({ target: 'background', type: 'CAPTURE_FRAME_NOW', tabId });
      if (!result.ok) {
        reportFailure('Could not capture a frame', result);
        return;
      }
      if (isEngineSnapshot(result.data)) applySnapshotWithTicket(result.data, ticket);
      toast.success('Frame captured.', { id: 'sp-success|Frame captured.', duration: 5200 });
    } finally {
      setBusyFlag('frame', false);
    }
  }, [applySnapshotWithTicket, reportFailure, setBusyFlag]);

  const cancelPendingFlush = useCallback(async () => {
    const tabId = tabRef.current?.id ?? null;
    const rt = snapshotViewRef.current?.snapshot.runtime ?? null;
    if (tabId === null || !isAttachedHere(rt, tabId) || busyRef.current.cancel) return;

    setBusyFlag('cancel', true);
    try {
      const ticket = (stateTicketSeq.current += 1);
      const result = await sendCommand<EngineSnapshot>({ target: 'background', type: 'CANCEL_PENDING_FLUSH', tabId });
      if (!result.ok) {
        reportFailure('Could not cancel the auto-draft', result);
        return;
      }
      if (isEngineSnapshot(result.data)) applySnapshotWithTicket(result.data, ticket);
      toast.info('Auto-draft cancelled', { id: 'sp-info|Auto-draft cancelled', duration: 4200 });
    } finally {
      setBusyFlag('cancel', false);
    }
  }, [applySnapshotWithTicket, reportFailure, setBusyFlag]);

  const tryDemo = useCallback(async () => {
    if (demoBusyRef.current) return;
    demoBusyRef.current = true;
    setDemoBusy(true);
    try {
      await seedDemoLibrary();
      let sessionId: string | undefined;
      try {
        const recent = await loadRecentSessions(1);
        sessionId = recent[0]?.sessionId;
      } catch (error) {
        console.warn(LOG_PREFIX, `Could not read recent sessions for the demo: ${errorMessage(error)}`);
      }

      setDemoDismissed(true);
      openWorkspaceSafe(sessionId ? { sessionId } : {});
      toast.success('Sample library ready — opening the workspace.', {
        id: 'sp-success|Sample library ready',
        duration: 4500,
      });

      if (hasChromeRuntime()) {
        scheduleLibraryRefresh(50);
        void fetchEngineState(tabRef.current?.id ?? null);
      }
    } catch (error) {
      const text = `Could not load the sample library: ${errorMessage(error)}`;
      console.error(LOG_PREFIX, text);
      toast.error(text, { id: `sp-error|${text}`, duration: 7000 });
    } finally {
      demoBusyRef.current = false;
      setDemoBusy(false);
    }
  }, [fetchEngineState, scheduleLibraryRefresh, setDemoDismissed]);

  /* ------------------------------ Subscriptions --------------------------- */

  useEffect(() => {
    const handleRuntimeMessage = (message: unknown): boolean => {
      if (!isRecord(message) || message.target !== 'sidepanel') return false;

      if (message.type === 'ENGINE_STATE') {
        if (isEngineSnapshot(message.snapshot)) {
          const ticket = (stateTicketSeq.current += 1);
          applySnapshotWithTicket(message.snapshot, ticket);
        }
        return false;
      }
      if (message.type === 'LIBRARY_CHANGED') {
        scheduleLibraryRefresh(250);
        return false;
      }
      return false;
    };

    const onActivated = (): void => {
      void refreshCurrentTab();
    };
    const onUpdated = (tabId: number, changeInfo: chrome.tabs.OnUpdatedInfo, updated: chrome.tabs.Tab): void => {
      handleTabUpdated(tabId, changeInfo, updated);
    };
    const onRemoved = (tabId: number): void => {
      if (tabId === tabRef.current?.id) void refreshCurrentTab();
    };
    const onFocusChanged = (windowId: number): void => {
      if (windowId !== chrome.windows.WINDOW_ID_NONE) void refreshCurrentTab();
    };

    // Subscribe before the first fetches so no broadcast is missed.
    try {
      chrome.runtime.onMessage.addListener(handleRuntimeMessage);
    } catch (error) {
      console.error(LOG_PREFIX, `Could not subscribe to background broadcasts: ${errorMessage(error)}`);
    }
    try {
      chrome.tabs.onActivated.addListener(onActivated);
      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs.onRemoved.addListener(onRemoved);
      chrome.windows.onFocusChanged.addListener(onFocusChanged);
    } catch (error) {
      console.warn(LOG_PREFIX, `Tab listeners unavailable: ${errorMessage(error)}`);
    }

    void refreshCurrentTab(true);
    void fetchLibrary();

    return () => {
      try {
        chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
      } catch {
        // Extension context went away (panel closing) — nothing left to detach.
      }
      try {
        chrome.tabs.onActivated.removeListener(onActivated);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        chrome.tabs.onRemoved.removeListener(onRemoved);
        chrome.windows.onFocusChanged.removeListener(onFocusChanged);
      } catch {
        // Extension context went away — nothing left to detach.
      }
      if (libraryTimerRef.current !== null) {
        window.clearTimeout(libraryTimerRef.current);
        libraryTimerRef.current = null;
      }
    };
  }, [applySnapshotWithTicket, fetchLibrary, handleTabUpdated, refreshCurrentTab, scheduleLibraryRefresh]);

  /* --------------------------------- Output ------------------------------- */

  const onboardingVisible =
    settingsLoaded && settings !== null && settings.apiKey.trim() === '' && !demoDismissed;

  return {
    tab,
    snapshot: snapshotView?.snapshot ?? null,
    clockOffset: snapshotView?.clockOffset ?? 0,
    library,
    libraryLoading,
    libraryError,
    primaryBusy,
    frameBusy: busy.frame,
    generateBusy: busy.generate,
    cancelBusy: busy.cancel,
    settings,
    settingsLoaded,
    onboardingVisible,
    demoBusy,
    updateSettings,
    onPrimary: handlePrimary,
    onCaptureFrame: () => {
      void captureFrameNow();
    },
    onGenerateNow: () => {
      void generateNow();
    },
    onCancelPendingFlush: () => {
      void cancelPendingFlush();
    },
    onRefreshLibrary: () => {
      void fetchLibrary();
    },
    onSetAudioMode: (mode) => {
      void setAudioMode(mode);
    },
    onSetNoteLanguage: (code) => {
      void setNoteLanguage(code);
    },
    onTryDemo: () => {
      void tryDemo();
    },
  };
}
