/**
 * Tiny hash router for the full-page workspace (#/library, #/graph,
 * #/session/<id>, #/chat, #/review, #/settings).
 *
 * The browser's own hash history is the source of truth for back/forward;
 * a small index stack kept in sessionStorage mirrors it so the top bar arrows
 * can be disabled at the bounds even after a reload.
 */
import { useSyncExternalStore } from 'react';

export type SessionTab = 'notes' | 'slides' | 'connections' | 'quiz' | 'audio' | 'chat';

export type WorkspaceRoute =
  | { path: 'library' }
  | { path: 'graph' }
  | { path: 'chat' }
  | { path: 'review' }
  | { path: 'settings' }
  | { path: 'session'; sessionId: string; tab?: SessionTab };

/** Direction of the last route change, used to pick the page transition side. */
export type RouteDirection = 'forward' | 'back' | 'initial';

export interface RouterSnapshot {
  route: WorkspaceRoute;
  hash: string;
  canGoBack: boolean;
  canGoForward: boolean;
  direction: RouteDirection;
}

const HISTORY_STORAGE_KEY = 'ambient-notes.workspace.history.v1';
const SESSION_TABS: ReadonlySet<string> = new Set<SessionTab>([
  'notes',
  'slides',
  'connections',
  'quiz',
  'audio',
  'chat',
]);
const FALLBACK_HASH = '#/library';

interface HistoryState {
  stack: string[];
  index: number;
}

/* -------------------------------------------------------------------------- */
/* Parsing / formatting                                                       */
/* -------------------------------------------------------------------------- */

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function parseTab(raw: string | null): SessionTab | undefined {
  if (!raw) return undefined;
  const value = raw.trim().toLowerCase();
  return SESSION_TABS.has(value) ? (value as SessionTab) : undefined;
}

export function parseRoute(hash: string): WorkspaceRoute {
  const raw = (hash || '').replace(/^#/, '');
  const queryIndex = raw.indexOf('?');
  const pathPart = queryIndex >= 0 ? raw.slice(0, queryIndex) : raw;
  const queryPart = queryIndex >= 0 ? raw.slice(queryIndex + 1) : '';
  const segments = pathPart
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(safeDecode);

  if (segments.length === 0) return { path: 'library' };
  const [first, second] = segments;

  if (first === 'session') {
    if (!second) return { path: 'library' };
    const tab = parseTab(new URLSearchParams(queryPart).get('tab'));
    return tab ? { path: 'session', sessionId: second, tab } : { path: 'session', sessionId: second };
  }
  if (first === 'graph') return { path: 'graph' };
  if (first === 'chat') return { path: 'chat' };
  if (first === 'review') return { path: 'review' };
  if (first === 'settings') return { path: 'settings' };
  if (first === 'library') return { path: 'library' };
  return { path: 'library' };
}

export function routeToHash(route: WorkspaceRoute): string {
  switch (route.path) {
    case 'library':
      return FALLBACK_HASH;
    case 'graph':
      return '#/graph';
    case 'chat':
      return '#/chat';
    case 'review':
      return '#/review';
    case 'settings':
      return '#/settings';
    case 'session': {
      const base = `#/session/${encodeURIComponent(route.sessionId)}`;
      return route.tab ? `${base}?tab=${route.tab}` : base;
    }
  }
}

/** Builds the canonical hash for a session deep link. */
export function sessionHash(sessionId: string, tab?: SessionTab): string {
  const hash = `#/session/${encodeURIComponent(sessionId)}`;
  return tab ? `${hash}?tab=${tab}` : hash;
}

/** Accepts "#/chat", "/chat", "chat" or "#/session/x?tab=quiz". */
function toHash(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return FALLBACK_HASH;
  if (trimmed.startsWith('#')) return trimmed;
  if (trimmed.startsWith('/')) return `#${trimmed}`;
  return `#/${trimmed}`;
}

function canonicalize(hash: string): string {
  const raw = hash && hash.startsWith('#') ? hash : toHash(hash || FALLBACK_HASH);
  if (raw === '#' || raw === '#/') return FALLBACK_HASH;
  const route = parseRoute(raw);
  return routeToHash(route);
}

function currentLocationHash(): string {
  return typeof window === 'undefined' ? '' : window.location.hash || '';
}

/* -------------------------------------------------------------------------- */
/* History/index stack                                                        */
/* -------------------------------------------------------------------------- */

let historyState: HistoryState = { stack: [FALLBACK_HASH], index: 0 };
let snapshot: RouterSnapshot = {
  route: { path: 'library' },
  hash: FALLBACK_HASH,
  canGoBack: false,
  canGoForward: false,
  direction: 'initial',
};
let lastDirection: RouteDirection = 'initial';
let initialized = false;
const listeners = new Set<() => void>();

function readStoredHistory(): HistoryState | null {
  try {
    const raw = window.sessionStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const candidate = parsed as { stack?: unknown; index?: unknown };
    if (!Array.isArray(candidate.stack)) return null;
    const stack = candidate.stack.filter((item): item is string => typeof item === 'string' && item.length > 0);
    if (stack.length === 0) return null;
    const index = typeof candidate.index === 'number' && Number.isFinite(candidate.index) ? Math.trunc(candidate.index) : 0;
    if (index < 0 || index >= stack.length) return null;
    return { stack, index };
  } catch {
    return null;
  }
}

function storeHistory(): void {
  try {
    window.sessionStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(historyState));
  } catch {
    // sessionStorage unavailable (private mode / quota): arrows still work in-memory.
  }
}

function buildSnapshot(): RouterSnapshot {
  const hash = historyState.stack[historyState.index] ?? FALLBACK_HASH;
  return {
    route: parseRoute(hash),
    hash,
    canGoBack: historyState.index > 0,
    canGoForward: historyState.index < historyState.stack.length - 1,
    direction: lastDirection,
  };
}

function emit(): void {
  for (const listener of listeners) listener();
}

function refresh(): void {
  snapshot = buildSnapshot();
  emit();
}

function handleHashChange(): void {
  const rawHash = currentLocationHash();
  const canonical = canonicalize(rawHash);
  if (rawHash !== canonical) {
    try {
      window.history.replaceState(null, '', canonical);
    } catch {
      // Ignore: location.hash can still be used for navigation.
    }
  }

  const { stack, index } = historyState;
  // navigate() already updated the stack before changing location.hash.
  if (stack[index] === canonical) {
    refresh();
    return;
  }
  // Real browser back.
  if (index > 0 && stack[index - 1] === canonical) {
    lastDirection = 'back';
    historyState = { stack, index: index - 1 };
    storeHistory();
    refresh();
    return;
  }
  // Real browser forward.
  if (index < stack.length - 1 && stack[index + 1] === canonical) {
    lastDirection = 'forward';
    historyState = { stack, index: index + 1 };
    storeHistory();
    refresh();
    return;
  }
  // Typed / external hash: start a fresh branch at this point.
  lastDirection = 'forward';
  const nextStack = [...stack.slice(0, index + 1), canonical];
  historyState = { stack: nextStack, index: nextStack.length - 1 };
  storeHistory();
  refresh();
}

function ensureInit(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const rawHash = currentLocationHash();
  const canonical = canonicalize(rawHash);
  if (rawHash !== canonical) {
    try {
      window.history.replaceState(null, '', canonical);
    } catch {
      // Ignore and keep going with the canonical hash in memory.
    }
  }

  const stored = readStoredHistory();
  if (stored && stored.stack[stored.index] === canonical) {
    historyState = stored;
  } else {
    historyState = { stack: [canonical], index: 0 };
    storeHistory();
  }
  snapshot = buildSnapshot();
  window.addEventListener('hashchange', handleHashChange);
}

if (typeof window !== 'undefined') {
  ensureInit();
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/** Pushes a new history entry (no-op when already on the target route). */
export function navigate(path: string): void {
  ensureInit();
  const canonical = canonicalize(toHash(path));
  const { stack, index } = historyState;
  if (stack[index] === canonical) {
    snapshot = buildSnapshot();
    return;
  }

  lastDirection = 'forward';
  const nextStack = [...stack.slice(0, index + 1), canonical];
  historyState = { stack: nextStack, index: nextStack.length - 1 };
  storeHistory();
  snapshot = buildSnapshot();
  try {
    window.location.hash = canonical;
  } catch {
    // If assigning hash fails the snapshot still reflects the requested route.
  }
  emit();
}

export function goBack(): void {
  ensureInit();
  if (historyState.index <= 0) return;
  window.history.back();
}

export function goForward(): void {
  ensureInit();
  if (historyState.index >= historyState.stack.length - 1) return;
  window.history.forward();
}

function subscribe(listener: () => void): () => void {
  ensureInit();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): RouterSnapshot {
  return snapshot;
}

export function useRouter(): RouterSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
