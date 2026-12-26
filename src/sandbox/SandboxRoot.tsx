import { lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert } from 'lucide-react';
import type { EngineSnapshot } from '../shared/types';
import type { EngineState } from '../shared/types';
import { DashboardOverlay } from './components/DashboardOverlay';
import { SidePanelDrawer } from './components/SidePanelDrawer';
import { SiteHeader } from './components/SiteHeader';
import { TubeLabHome } from './components/TubeLabHome';
import { TubeLabWatch } from './components/TubeLabWatch';
import {
  SANDBOX_HOME_URL,
  activateSandboxTab,
  sandboxBridge,
  updateSandboxTab,
} from './shim/bridge';
import { resumeCaptureContext } from './shim/capture-graph';
import { loadSandboxVideos, type SandboxVideo } from './videos';
import { SandboxTourGuide, type SandboxTourStep } from './components/SandboxTourGuide';

/**
 * The real workspace dashboard is loaded lazily: its hash router attaches a
 * module-level `hashchange` listener as soon as the module is evaluated, so it
 * is only imported once the judge actually opens the dashboard.
 */
const LazyWorkspaceApp = lazy(async () => {
  const module = await import('../workspace/WorkspaceApp');
  return { default: module.WorkspaceApp };
});

const HOME_TAB_TITLE = 'TubeLab — Learn something new in a minute';

type DummyRoute = { view: 'home' } | { view: 'watch'; videoId: string };

function parseDummyRoute(): DummyRoute {
  try {
    const watch = new URLSearchParams(window.location.search).get('watch');
    if (watch) return { view: 'watch', videoId: watch };
  } catch {
    // Fall through to home.
  }
  return { view: 'home' };
}

/** Returns the workspace hash (canonicalised) when `hash` is a workspace route. */
function parseWorkspaceHash(hash: string): string | null {
  if (!hash) return null;
  if (hash === '#' || hash === '#/' || hash === '#/library') return hash === '#/library' ? hash : '#/library';
  const raw = hash.replace(/^#/, '');
  const segments = raw.split('?')[0]?.split('/').filter(Boolean) ?? [];
  const first = segments[0];
  if (first === 'graph' || first === 'chat' || first === 'review' || first === 'settings') return hash;
  if (first === 'session' && segments[1]) return hash;
  return null;
}

/** Path + query for the dummy site (never a hash: the hash belongs to the workspace). */
function dummyUrlFor(route: DummyRoute): string {
  return route.view === 'watch' ? `?watch=${encodeURIComponent(route.videoId)}` : '';
}

function pathFor(route: DummyRoute): string {
  return `${window.location.pathname}${dummyUrlFor(route)}`;
}

function badgeLabel(state: EngineState | null): string | null {
  switch (state) {
    case 'LISTENING':
      return 'LIVE';
    case 'ARMED':
      return 'READY';
    case 'GENERATING':
      return 'NOTES';
    case 'PAUSED_BUFFERING':
    case 'AD_PAUSED':
      return 'PAUSED';
    case 'SAVED':
      return 'SAVED';
    default:
      return null;
  }
}

function snapshotFrom(value: unknown): EngineSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as { ok?: unknown; data?: unknown };
  if (candidate.ok !== true) return null;
  const data = candidate.data as EngineSnapshot | undefined;
  if (!data || typeof data !== 'object' || !data.runtime || typeof data.runtime.state !== 'string') return null;
  return data;
}

interface SandboxRootProps {
  /** Set when the real runtime (offscreen + engine) failed to start. */
  runtimeError?: string | null;
}

export function SandboxRoot({ runtimeError = null }: SandboxRootProps) {
  /* ------------------------------- Routing -------------------------------- */

  const initialRoute = useMemo(parseDummyRoute, []);
  const initialWorkspaceHash = useMemo(() => parseWorkspaceHash(window.location.hash), []);
  const [route, setRoute] = useState<DummyRoute>(initialRoute);
  const routeRef = useRef(route);
  routeRef.current = route;

  const [dashboardOpen, setDashboardOpen] = useState<boolean>(initialWorkspaceHash !== null);
  const dashboardOpenRef = useRef(dashboardOpen);
  dashboardOpenRef.current = dashboardOpen;

  /* -------------------------------- Videos -------------------------------- */

  const [videos, setVideos] = useState<SandboxVideo[]>([]);
  const [videosLoading, setVideosLoading] = useState(true);
  const [videosError, setVideosError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setVideosLoading(true);
    setVideosError(null);
    loadSandboxVideos(controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return;
        setVideos(list);
        setVideosLoading(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setVideosError(error instanceof Error ? error.message : String(error));
        setVideosLoading(false);
      });
    return () => controller.abort();
  }, [reloadTick]);

  const activeVideo = route.view === 'watch' ? videos.find((video) => video.id === route.videoId) ?? null : null;

  // Deep link to a clip that no longer exists → quietly fall back to Home.
  useEffect(() => {
    if (route.view !== 'watch' || videosLoading) return;
    if (activeVideo) return;
    try {
      window.history.replaceState({ tubelab: true }, '', pathFor({ view: 'home' }));
    } catch {
      // Ignore history failures.
    }
    setRoute({ view: 'home' });
  }, [route, videosLoading, activeVideo]);

  const tabUrl = activeVideo ? `https://tubelab.demo/watch?v=${encodeURIComponent(activeVideo.id)}` : SANDBOX_HOME_URL;
  const tabTitle = activeVideo ? `${activeVideo.title} — TubeLab` : HOME_TAB_TITLE;

  // Keep the fake tab, the document title (read by the real GenericObserver)
  // and the meta description in sync with what the dummy site is showing.
  const activeVideoRef = useRef(activeVideo);
  activeVideoRef.current = activeVideo;
  useEffect(() => {
    const current = activeVideoRef.current;
    document.title = current ? current.title : HOME_TAB_TITLE;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (meta) {
      meta.content = current
        ? current.description
        : 'TubeLab — a dummy video site for the Ambient Notes live sandbox.';
    }
    // Navigations reset playback state; the next play event flips it back.
    updateSandboxTab({ url: tabUrl, title: tabTitle, playing: false });
  }, [tabUrl, tabTitle]);

  /* ------------------------------ Navigation ------------------------------ */

  const navigateDummy = useCallback((next: DummyRoute, mode: 'push' | 'replace') => {
    const url = pathFor(next);
    try {
      if (mode === 'push') window.history.pushState({ tubelab: true }, '', url);
      else window.history.replaceState({ tubelab: true }, '', url);
    } catch {
      // History API unavailable: in-memory routing still works.
    }
    setRoute(next);
  }, []);

  const openWatch = useCallback(
    (videoId: string) => {
      navigateDummy({ view: 'watch', videoId }, 'push');
      window.scrollTo({ top: 0, behavior: 'auto' });
    },
    [navigateDummy],
  );

  const goHome = useCallback(() => {
    navigateDummy({ view: 'home' }, 'push');
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [navigateDummy]);

  const enterDashboard = useCallback((hash: string) => {
    const target = hash && hash.startsWith('#') ? hash : '#/library';
    dashboardOpenRef.current = true;
    setDashboardOpen(true);
    if (window.location.hash !== target) {
      // Hash assignment is consumed by the real workspace router.
      window.location.hash = target;
    }
  }, []);

  const exitDashboard = useCallback(() => {
    dashboardOpenRef.current = false;
    setDashboardOpen(false);
    try {
      // replaceState does not fire hashchange, so the workspace router stays
      // quiet while the dummy site takes its URL back.
      window.history.replaceState({ tubelab: true }, '', pathFor(routeRef.current));
    } catch {
      // Ignore history failures.
    }
    activateSandboxTab();
  }, []);

  // The shim calls this for chrome.tabs.create({ url: ...workspace.html#/... }).
  useEffect(() => {
    sandboxBridge.openDashboard = enterDashboard;
    return () => {
      if (sandboxBridge.openDashboard === enterDashboard) sandboxBridge.openDashboard = null;
    };
  }, [enterDashboard]);

  // Another part of the page (or the workspace's own links) changed the hash.
  useEffect(() => {
    const onHashChange = () => {
      const target = parseWorkspaceHash(window.location.hash);
      if (target && !dashboardOpenRef.current) {
        dashboardOpenRef.current = true;
        setDashboardOpen(true);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Browser back/forward between TubeLab pages. While the workspace overlay is
  // open the hash router owns history, so dummy routes are only read when the
  // overlay is closed.
  useEffect(() => {
    const onPopState = () => {
      if (dashboardOpenRef.current) return;
      setRoute(parseDummyRoute());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Announce the dummy tab as active when the sandbox loads or regains focus.
  useEffect(() => {
    activateSandboxTab();
    const onFocus = () => {
      if (!dashboardOpenRef.current) activateSandboxTab();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  /* --------------------------- Playback reporting -------------------------- */

  const handlePlaybackChange = useCallback((video: HTMLVideoElement, playing: boolean) => {
    // Late pause events from an element that already left the DOM are ignored.
    if (sandboxBridge.tab.video !== video) return;
    if (playing) resumeCaptureContext();
    updateSandboxTab({ playing });
  }, []);

  /* ------------------------- Live engine / settings ------------------------ */

  const [engineSnapshot, setEngineSnapshot] = useState<EngineSnapshot | null>(null);
  const [hasApiKey, setHasApiKey] = useState(false);

  useEffect(() => {
    let alive = true;
    const onMessage = (message: unknown): boolean => {
      if (!message || typeof message !== 'object') return false;
      const record = message as { target?: unknown; type?: unknown; snapshot?: unknown };
      if (record.target !== 'sidepanel') return false;
      if (record.type === 'ENGINE_STATE') {
        const snapshot = record.snapshot as EngineSnapshot | undefined;
        if (snapshot && snapshot.runtime && typeof snapshot.runtime.state === 'string') {
          setEngineSnapshot(snapshot);
        }
      }
      return false;
    };
    chrome.runtime.onMessage.addListener(onMessage);
    void chrome.runtime
      .sendMessage({ target: 'background', type: 'GET_ENGINE_STATE' })
      .then((response: unknown) => {
        const snapshot = snapshotFrom(response);
        if (alive && snapshot) setEngineSnapshot(snapshot);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      chrome.runtime.onMessage.removeListener(onMessage);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    // Real settings module: the same chrome.storage.local record the side panel
    // and workspace read/write (key "ambient-notes.settings.v1").
    void import('../shared/settings')
      .then((settingsModule) => {
        if (!alive) return;
        const apply = (settings: { apiKey?: string }): void => setHasApiKey(Boolean(settings.apiKey && settings.apiKey.trim()));
        void settingsModule.loadSettings().then((settings) => { if (alive) apply(settings); }).catch(() => undefined);
        settingsModule.subscribeSettings((settings) => { if (alive) apply(settings); });
      })
      .catch(() => undefined);
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string): void => {
      if (areaName !== 'local' || !changes?.['ambient-notes.settings.v1']) return;
      const next = changes['ambient-notes.settings.v1'].newValue as { apiKey?: string } | undefined;
      setHasApiKey(Boolean(next && typeof next.apiKey === 'string' && next.apiKey.trim()));
    };
    chrome.storage.onChanged.addListener(onStorageChanged);
    return () => {
      alive = false;
      chrome.storage.onChanged.removeListener(onStorageChanged);
    };
  }, []);

  /* --------------------------- Side panel drawer --------------------------- */

  const [panelOpen, setPanelOpen] = useState(false);
  const [panelMounted, setPanelMounted] = useState(false);
  const [hasOpenedPanel, setHasOpenedPanel] = useState(false);
  const panelOpenRef = useRef(false);

  const togglePanel = useCallback(() => {
    const next = !panelOpenRef.current;
    panelOpenRef.current = next;
    setPanelOpen(next);
    if (next) {
      setPanelMounted(true);
      setHasOpenedPanel(true);
    }
  }, []);

  const closePanel = useCallback(() => {
    panelOpenRef.current = false;
    setPanelOpen(false);
  }, []);

  /* --------------------------------- Render -------------------------------- */

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');

  const engineState = engineSnapshot?.runtime.state ?? null;
  const captureAttached = engineSnapshot?.runtime.captureAttached === true;
  const isListening = captureAttached && engineState !== 'IDLE' && engineState !== 'SAVED';
  const liveLabel = captureAttached ? badgeLabel(engineState) : null;
  const drawerOpen = panelOpen && !dashboardOpen;

  /* ---------------------- Action-driven guided tour ----------------------- */

  const [tourActive, setTourActive] = useState<boolean>(initialWorkspaceHash === null);
  const [hasStartedCapture, setHasStartedCapture] = useState(false);
  const [readyToStop, setReadyToStop] = useState(false);

  const chunkCount = engineSnapshot?.runtime.chunkCount ?? 0;

  useEffect(() => {
    if (isListening) {
      setHasStartedCapture(true);
    }
  }, [isListening]);

  // After ~20s of listening (or 4+ transcript clips), nudge the user to Stop & Save.
  useEffect(() => {
    if (!isListening) return;
    if (chunkCount >= 4) {
      setReadyToStop(true);
      return;
    }
    const timer = window.setTimeout(() => setReadyToStop(true), 20_000);
    return () => window.clearTimeout(timer);
  }, [isListening, chunkCount]);

  const desiredTourStep: SandboxTourStep | null = useMemo(() => {
    if (dashboardOpen) return null;
    if (route.view === 'home') return 0;
    if (!panelOpen) return 1;
    if (!isListening && hasStartedCapture) return 5;
    if (!isListening) return 2;
    if (!readyToStop) return 3;
    return 4;
  }, [dashboardOpen, route.view, panelOpen, isListening, hasStartedCapture, readyToStop]);

  const handleStartTour = useCallback(() => {
    setTourActive(true);
  }, []);

  useEffect(() => {
    if (tourActive && desiredTourStep === null) {
      setTourActive(false);
    }
  }, [tourActive, desiredTourStep]);

  const shellRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const header = shell.querySelector<HTMLElement>('.tb-top');
    if (!header) return;
    const updateHeight = () => {
      const h = Math.round(header.getBoundingClientRect().height);
      if (h > 0) shell.style.setProperty('--tb-top-h', `${h}px`);
    };
    updateHeight();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateHeight) : null;
    ro?.observe(header);
    window.addEventListener('resize', updateHeight);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updateHeight);
    };
  }, [dashboardOpen, route.view]);

  return (
    <div
      ref={shellRef}
      className={`tb-shell${drawerOpen ? ' has-panel' : ''}${dashboardOpen ? ' has-dashboard' : ''}`}
    >
      {runtimeError ? (
        <div className="tb-error-banner" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <span>
            <strong>The live runtime did not start.</strong> The dummy site still works, but capture is
            unavailable in this browser: {runtimeError}
          </span>
        </div>
      ) : null}

      <SiteHeader
        url={tabUrl}
        panelOpen={drawerOpen}
        hintVisible={!hasOpenedPanel && !dashboardOpen}
        listening={isListening}
        liveLabel={liveLabel}
        hasKey={hasApiKey}
        query={query}
        activeTab={dashboardOpen ? 'workspace' : 'youtube'}
        onQueryChange={setQuery}
        onTogglePanel={togglePanel}
        onOpenDashboard={() => enterDashboard('#/library')}
        onHome={() => {
          if (dashboardOpen) exitDashboard();
          goHome();
        }}
        onBack={() => {
          if (dashboardOpen) exitDashboard();
          else goHome();
        }}
        onStartTour={handleStartTour}
      />

      {activeVideo ? (
        <TubeLabWatch
          video={activeVideo}
          videos={videos}
          onWatch={openWatch}
          onHome={goHome}
          onPlaybackChange={handlePlaybackChange}
        />
      ) : (
        <TubeLabHome
          videos={videos}
          loading={videosLoading}
          error={videosError}
          activeFilter={filter}
          query={query}
          onFilterChange={setFilter}
          onWatch={openWatch}
          onOpenDashboard={() => enterDashboard('#/library')}
          onRetry={() => setReloadTick((tick) => tick + 1)}
        />
      )}

      <footer className="tb-footer">
        <span className="tb-footer-brand">Benchmate</span>
        <span className="tb-footer-text">
          Interactive study preview. Not affiliated with YouTube.
        </span>
      </footer>

      <SidePanelDrawer open={drawerOpen} mounted={panelMounted} onClose={closePanel} />

      <SandboxTourGuide
        step={tourActive ? desiredTourStep : null}
        onDismiss={() => setTourActive(false)}
      />

      {dashboardOpen ? (
        <DashboardOverlay onExit={exitDashboard}>
          <LazyWorkspaceApp />
        </DashboardOverlay>
      ) : null}
    </div>
  );
}
