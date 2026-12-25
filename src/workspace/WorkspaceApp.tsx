import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { exportVideo } from '../storage/export';
import { deleteSession, renameSession } from '../storage/repository';
import { sendBackgroundCommand } from '../shared/messaging';
import type { EngineSnapshot, ExportFormat, LibraryData } from '../shared/types';
import { errorMessage, triggerDownload } from '../shared/ui-utils';
import { loadSessionBundle, loadVisibleLibrary, seedDemoLibrary } from './data';
import type { SessionBundle } from './data/types';
import { WorkspaceSidebar, type RecentSessionEntry, type WorkspaceSection } from './layout/WorkspaceSidebar';
import { TopBar, type RecentUpdateEntry, type SessionLayout } from './layout/TopBar';
import { goBack, goForward, navigate, sessionHash, useRouter, type SessionTab } from './lib/router';
import { GlobalChatView } from './views/GlobalChatView';
import { GraphView } from './views/GraphView';
import { LibraryView } from './views/LibraryView';
import { ReviewView } from './views/ReviewView';
import { SessionView } from './views/SessionView';
import { SettingsView } from './views/SettingsView';

const SIDEBAR_STORAGE_KEY = 'ambient-notes.workspace.railCollapsed';
const LAYOUT_STORAGE_KEY = 'ambient-notes.workspace.sessionLayout';
const LIBRARY_RELOAD_DEBOUNCE_MS = 320;
const RECENT_LIMIT = 8;
const SESSION_NOT_FOUND_MESSAGE = 'This session could not be found in local storage.';

interface BundleState {
  sessionId: string;
  bundle: SessionBundle | null;
  loading: boolean;
  error: string | null;
}

interface RuntimeSignature {
  sessionId: string | null;
  noteCount: number;
  latestNoteVersion: number | null;
  state: string;
}

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSidebarCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // Storage disabled: keep the preference for this page view only.
  }
}

function readSessionLayout(): SessionLayout {
  try {
    const stored = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (stored === 'split' || stored === 'source' || stored === 'study') return stored;
  } catch {
    // Ignore storage failures.
  }
  return 'split';
}

function writeSessionLayout(layout: SessionLayout): void {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  } catch {
    // Storage disabled: keep the preference for this page view only.
  }
}

function timestampOf(value: string): number {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

function isEngineSnapshotLike(value: unknown): value is EngineSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { runtime?: unknown; debugLog?: unknown; serverTime?: unknown };
  const runtime = candidate.runtime as { state?: unknown; captureAttached?: unknown } | null | undefined;
  return (
    !!runtime &&
    typeof runtime === 'object' &&
    typeof runtime.state === 'string' &&
    typeof runtime.captureAttached === 'boolean' &&
    Array.isArray(candidate.debugLog) &&
    typeof candidate.serverTime === 'number' &&
    Number.isFinite(candidate.serverTime)
  );
}

function sectionFor(route: { path: string }): WorkspaceSection {
  switch (route.path) {
    case 'graph':
      return 'graph';
    case 'chat':
      return 'chat';
    case 'review':
      return 'review';
    case 'settings':
      return 'settings';
    case 'session':
      return 'session';
    default:
      return 'library';
  }
}

function deriveRecentSessions(library: LibraryData | null): RecentSessionEntry[] {
  if (!library) return [];
  const all = [...library.playlists.flatMap((group) => group.sessions), ...library.standalone];
  return all
    .slice()
    .sort((a, b) => timestampOf(b.updatedAt) - timestampOf(a.updatedAt) || a.id.localeCompare(b.id))
    .slice(0, RECENT_LIMIT)
    .map((session) => ({
      id: session.id,
      title: session.title.trim() || 'Untitled video',
    }));
}

/** Sessions ordered by most recent update, for the top-bar notification bell. */
function deriveRecentUpdates(library: LibraryData | null): RecentUpdateEntry[] {
  if (!library) return [];
  const all = [...library.playlists.flatMap((group) => group.sessions), ...library.standalone];
  return all
    .slice()
    .sort((a, b) => timestampOf(b.updatedAt) - timestampOf(a.updatedAt) || a.id.localeCompare(b.id))
    .slice(0, 8)
    .map((session) => ({
      id: session.id,
      title: session.title.trim() || 'Untitled video',
      updatedAt: session.updatedAt,
    }));
}

/** Route identity for page transitions: session tab changes stay in one page. */
function routePageKey(route: { path: string; sessionId?: string }): string {
  return route.path === 'session' ? `session:${route.sessionId ?? ''}` : route.path;
}

export function WorkspaceApp() {
  const router = useRouter();
  const route = router.route;

  const [library, setLibrary] = useState<LibraryData | null>(null);
  const [libraryLoading, setLibraryLoading] = useState(true);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const libraryTicketRef = useRef(0);

  const [bundleState, setBundleState] = useState<BundleState | null>(null);
  const bundleTicketRef = useRef(0);

  const [engineSnapshot, setEngineSnapshot] = useState<EngineSnapshot | null>(null);

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readSidebarCollapsed);
  const [sessionLayout, setSessionLayout] = useState<SessionLayout>(readSessionLayout);
  const [seeding, setSeeding] = useState(false);
  const seedingRef = useRef(false);
  const clearingRef = useRef(false);

  const activeSessionId = route.path === 'session' ? route.sessionId : null;

  /* ------------------------------ Library load ----------------------------- */

  const reloadLibrary = useCallback(async (): Promise<void> => {
    const ticket = (libraryTicketRef.current += 1);
    setLibraryLoading(true);
    try {
      const data = await loadVisibleLibrary();
      if (ticket !== libraryTicketRef.current) return;
      setLibrary(data);
      setLibraryError(null);
    } catch (error) {
      if (ticket !== libraryTicketRef.current) return;
      setLibraryError(errorMessage(error));
    } finally {
      if (ticket === libraryTicketRef.current) setLibraryLoading(false);
    }
  }, []);

  /* ------------------------------ Session load ----------------------------- */

  const reloadBundle = useCallback(async (): Promise<void> => {
    const sessionId = activeSessionId;
    const ticket = (bundleTicketRef.current += 1);
    if (!sessionId) {
      setBundleState(null);
      return;
    }
    setBundleState((current) =>
      current && current.sessionId === sessionId
        ? { ...current, loading: true, error: null }
        : { sessionId, bundle: null, loading: true, error: null },
    );
    try {
      const next = await loadSessionBundle(sessionId);
      if (ticket !== bundleTicketRef.current) return;
      setBundleState({
        sessionId,
        bundle: next,
        loading: false,
        error: next ? null : SESSION_NOT_FOUND_MESSAGE,
      });
    } catch (error) {
      if (ticket !== bundleTicketRef.current) return;
      setBundleState({ sessionId, bundle: null, loading: false, error: errorMessage(error) });
    }
  }, [activeSessionId]);

  /* ------------------------------ Engine snapshot -------------------------- */

  const refreshEngine = useCallback(async (): Promise<void> => {
    try {
      const result = await sendBackgroundCommand<EngineSnapshot>({
        target: 'background',
        type: 'GET_ENGINE_STATE',
      });
      if (result.ok) setEngineSnapshot(result.data);
    } catch {
      // Service worker unavailable / extension context reloading: keep last known snapshot.
    }
  }, []);

  /* ------------------------------- Initial load ---------------------------- */

  useEffect(() => {
    void reloadLibrary();
    void refreshEngine();
  }, [reloadLibrary, refreshEngine]);

  // Reload the active session whenever the route targets a different one.
  useEffect(() => {
    if (!activeSessionId) {
      bundleTicketRef.current += 1;
      setBundleState(null);
      return;
    }
    void reloadBundle();
  }, [activeSessionId, reloadBundle]);

  // Refresh on window focus so changes made in the side panel show up.
  useEffect(() => {
    const onFocus = () => {
      if (document.hidden) return;
      void reloadLibrary();
      void refreshEngine();
      if (activeSessionId) void reloadBundle();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onFocus();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [reloadLibrary, refreshEngine, reloadBundle, activeSessionId]);

  // Background broadcasts: LIBRARY_CHANGED (debounced) + ENGINE_STATE.
  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;
    let libraryTimer: number | null = null;

    const scheduleLibraryReload = () => {
      if (libraryTimer !== null) window.clearTimeout(libraryTimer);
      libraryTimer = window.setTimeout(() => {
        libraryTimer = null;
        void reloadLibrary();
        if (activeSessionId) void reloadBundle();
        void refreshEngine();
      }, LIBRARY_RELOAD_DEBOUNCE_MS);
    };

    const listener = (message: unknown): boolean => {
      if (!message || typeof message !== 'object') return false;
      const record = message as { target?: unknown; type?: unknown; snapshot?: unknown };
      if (record.target !== 'sidepanel') return false;
      if (record.type === 'LIBRARY_CHANGED') {
        scheduleLibraryReload();
        return false;
      }
      if (record.type === 'ENGINE_STATE') {
        if (isEngineSnapshotLike(record.snapshot)) setEngineSnapshot(record.snapshot);
        return false;
      }
      return false;
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => {
      chrome.runtime.onMessage.removeListener(listener);
      if (libraryTimer !== null) window.clearTimeout(libraryTimer);
    };
  }, [reloadLibrary, reloadBundle, refreshEngine, activeSessionId]);

  // When the engine reports new note activity for the open session, reload the
  // bundle and library so freshly saved notes appear without a manual refresh.
  const lastRuntimeRef = useRef<RuntimeSignature | null>(null);
  useEffect(() => {
    const runtime = engineSnapshot?.runtime;
    if (!runtime) return;
    const next: RuntimeSignature = {
      sessionId: runtime.sessionId,
      noteCount: runtime.noteCount,
      latestNoteVersion: runtime.latestNoteVersion,
      state: runtime.state,
    };
    const previous = lastRuntimeRef.current;
    lastRuntimeRef.current = next;
    if (!previous) return;

    const sameSession = previous.sessionId !== null && previous.sessionId === next.sessionId;
    const notesBumped =
      sameSession &&
      (previous.noteCount !== next.noteCount || previous.latestNoteVersion !== next.latestNoteVersion);
    const justSaved = sameSession && previous.state !== 'SAVED' && next.state === 'SAVED';
    if (!notesBumped && !justSaved) return;

    void reloadLibrary();
    if (activeSessionId && next.sessionId === activeSessionId) void reloadBundle();
  }, [engineSnapshot, activeSessionId, reloadBundle, reloadLibrary]);

  /* --------------------------------- Handlers ------------------------------ */

  const handleSidebarOpenChange = useCallback((open: boolean) => {
    setSidebarCollapsed((current) => {
      const next = !open;
      if (next !== current) writeSidebarCollapsed(next);
      return next;
    });
  }, []);

  const handleChangeLayout = useCallback((layout: SessionLayout) => {
    setSessionLayout(layout);
    writeSessionLayout(layout);
  }, []);

  const handleOpenSession = useCallback((sessionId: string, tab?: SessionTab) => {
    navigate(sessionHash(sessionId, tab));
  }, []);

  const handleExportSession = useCallback(
    async (format: ExportFormat): Promise<void> => {
      if (!activeSessionId) return;
      try {
        const payload = await exportVideo(activeSessionId, format);
        triggerDownload(payload);
        toast.success(`Exported ${payload.filename}`);
      } catch (error) {
        toast.error(`Export failed: ${errorMessage(error)}`);
      }
    },
    [activeSessionId],
  );

  const handleRenameSession = useCallback(
    async (title: string): Promise<boolean> => {
      if (!activeSessionId) return false;
      const next = title.trim();
      if (!next) {
        toast.error('Title cannot be empty');
        return false;
      }
      try {
        const updated = await renameSession(activeSessionId, next);
        if (!updated) {
          toast.error('Session could not be found');
          return false;
        }
        setBundleState((current) =>
          current && current.sessionId === activeSessionId && current.bundle
            ? { ...current, bundle: { ...current.bundle, session: updated } }
            : current,
        );
        toast.success('Renamed');
        await reloadLibrary();
        await reloadBundle();
        return true;
      } catch (error) {
        toast.error(`Could not rename session: ${errorMessage(error)}`);
        return false;
      }
    },
    [activeSessionId, reloadBundle, reloadLibrary],
  );

  const handleDeleteSession = useCallback(async (): Promise<boolean> => {
    if (!activeSessionId) return false;
    try {
      const removed = await deleteSession(activeSessionId);
      if (!removed) {
        toast.error('Session was already removed');
      } else {
        toast.success('Video deleted');
      }
      navigate('#/library');
      await reloadLibrary();
      return true;
    } catch (error) {
      toast.error(`Could not delete session: ${errorMessage(error)}`);
      return false;
    }
  }, [activeSessionId, reloadLibrary]);

  const handleSeedDemo = useCallback(async (): Promise<void> => {
    if (seedingRef.current) return;
    seedingRef.current = true;
    setSeeding(true);
    try {
      const seeded = await seedDemoLibrary();
      if (seeded) toast.success('Sample library loaded');
      else toast.info('Library already has sessions');
      await reloadLibrary();
      if (activeSessionId) await reloadBundle();
    } catch (error) {
      toast.error(`Could not load sample library: ${errorMessage(error)}`);
    } finally {
      seedingRef.current = false;
      setSeeding(false);
    }
  }, [activeSessionId, reloadBundle, reloadLibrary]);

  const handleClearData = useCallback(async (): Promise<void> => {
    if (clearingRef.current) return;
    clearingRef.current = true;
    try {
      const result = await sendBackgroundCommand<EngineSnapshot>({
        target: 'background',
        type: 'CLEAR_STORAGE',
      });
      if (!result.ok) {
        toast.error(`Could not clear local data: ${result.message}`);
        return;
      }
      setEngineSnapshot(result.data);
      toast.success('Local data cleared');
      await reloadLibrary();
      if (activeSessionId) {
        navigate('#/library');
      } else {
        await reloadBundle();
      }
    } catch (error) {
      toast.error(`Could not clear local data: ${errorMessage(error)}`);
    } finally {
      clearingRef.current = false;
    }
  }, [activeSessionId, reloadBundle, reloadLibrary]);

  /* --------------------------------- Derive -------------------------------- */

  const bundle = activeSessionId && bundleState?.sessionId === activeSessionId ? bundleState.bundle : null;
  const bundleError = activeSessionId && bundleState?.sessionId === activeSessionId ? bundleState.error : null;
  const bundleLoading =
    activeSessionId !== null &&
    (bundleState?.sessionId !== activeSessionId || (bundleState?.loading ?? false));

  const recentSessions = useMemo(() => deriveRecentSessions(library), [library]);
  const recentUpdates = useMemo(() => deriveRecentUpdates(library), [library]);

  /* --------------------------------- Render -------------------------------- */

  let content;
  switch (route.path) {
    case 'session':
      content = (
        <SessionView
          bundle={bundle}
          loading={bundleLoading}
          error={bundleError}
          initialTab={route.tab ?? 'notes'}
          layout={sessionLayout}
          onRetry={() => void reloadBundle()}
          onReloadBundle={reloadBundle}
        />
      );
      break;
    case 'graph':
      content = <GraphView library={library} onOpenSession={handleOpenSession} />;
      break;
    case 'chat':
      content = <GlobalChatView library={library} onOpenSession={handleOpenSession} />;
      break;
    case 'review':
      content = <ReviewView library={library} onOpenSession={handleOpenSession} />;
      break;
    case 'settings':
      // Settings is a modal over the library so the workspace keeps context
      // and closing (X, Escape, backdrop or Done) returns to #/library.
      content = (
        <>
          <LibraryView
            library={library}
            loading={libraryLoading}
            error={libraryError}
            seeding={seeding}
            onOpenSession={handleOpenSession}
            onSeedDemo={handleSeedDemo}
            onRefresh={reloadLibrary}
          />
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) navigate('#/library');
            }}
          >
            <DialogContent className="flex max-h-[88vh] w-[min(94vw,820px)] max-w-[820px] flex-col gap-0 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-card p-0 shadow-[var(--shadow-popover)] sm:max-w-[820px]">
              <SettingsView
                library={library}
                engineSnapshot={engineSnapshot}
                onRefreshEngine={refreshEngine}
                onClearData={handleClearData}
                onEngineSnapshot={setEngineSnapshot}
                onClose={() => navigate('#/library')}
              />
            </DialogContent>
          </Dialog>
        </>
      );
      break;
    case 'library':
    default:
      content = (
        <LibraryView
          library={library}
          loading={libraryLoading}
          error={libraryError}
          seeding={seeding}
          onOpenSession={handleOpenSession}
          onSeedDemo={handleSeedDemo}
          onRefresh={reloadLibrary}
        />
      );
      break;
  }

  const activeSection = sectionFor(route);
  // Library (and the Settings dialog layered over it) is a scrollable warm-white
  // page; session, graph, chat and review own their full-height padded containers.
  const isPageRoute = route.path === 'library' || route.path === 'settings';
  // Page transition: the routed view is remounted under a keyed wrapper whose
  // enter direction comes from the router (forward → right, back → left).
  const pageKey = routePageKey(route);
  const pageDirection = router.direction === 'back' ? 'back' : router.direction === 'initial' ? 'initial' : 'forward';

  return (
    <SidebarProvider
      open={!sidebarCollapsed}
      onOpenChange={handleSidebarOpenChange}
      className="ws-sidebar-provider h-svh w-full overflow-hidden bg-[var(--bg-app)]"
    >
      <WorkspaceSidebar
        active={activeSection}
        activeSessionId={activeSessionId}
        recentSessions={recentSessions}
        onNavigate={navigate}
      />
      <SidebarInset className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-app)]">
        <TopBar
          route={route}
          canGoBack={router.canGoBack}
          canGoForward={router.canGoForward}
          onBack={goBack}
          onForward={goForward}
          onNavigate={navigate}
          bundle={bundle}
          bundleLoading={bundleLoading}
          bundleError={bundleError}
          onExportSession={handleExportSession}
          onRenameSession={handleRenameSession}
          onDeleteSession={handleDeleteSession}
          sessionLayout={sessionLayout}
          onChangeLayout={handleChangeLayout}
          engineSnapshot={engineSnapshot}
          recentUpdates={recentUpdates}
        />
        <div
          className={
            isPageRoute
              ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
              : 'flex min-h-0 flex-1 flex-col overflow-hidden px-4 pb-4 *:min-h-0'
          }
        >
          <div
            key={pageKey}
            className="ws-route flex min-h-0 min-w-0 flex-1 flex-col"
            data-direction={pageDirection}
            data-animate="true"
            data-page={route.path}
          >
            {content}
          </div>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
