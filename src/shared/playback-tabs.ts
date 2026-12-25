/**
 * Pure multi-tab playback arbitration for the background engine.
 *
 * Several YouTube tabs can be playing audio at once; only one tab can be
 * captured/transcribed at a time. "Playing" for cross-tab arbitration is
 * defined by the tab's `audible` flag (reported by chrome.tabs, no "tabs"
 * permission needed beyond the YouTube host permission). Chrome may reject
 * stream acquisition on an auto-switch (gesture requirement), so callers treat
 * the chosen tab as best-effort.
 */

import { isYouTubeVideoUrl } from './youtube-url';

export interface PlaybackTabInfo {
  tabId: number;
  windowId: number;
  active: boolean;
  audible: boolean;
  url?: string;
  title?: string;
  lastActivatedAt?: number;
}

/** True for a YouTube video page (watch / shorts / live / embed). */
export function isYouTubePlaybackTab(tab: PlaybackTabInfo): boolean {
  return typeof tab.url === 'string' && isYouTubeVideoUrl(tab.url);
}

function activationTime(tab: PlaybackTabInfo): number {
  return typeof tab.lastActivatedAt === 'number' && Number.isFinite(tab.lastActivatedAt)
    ? tab.lastActivatedAt
    : Number.NEGATIVE_INFINITY;
}

/** Most recently activated first, then tabId ascending for deterministic ties. */
function byRecency(a: PlaybackTabInfo, b: PlaybackTabInfo): number {
  const ra = activationTime(a);
  const rb = activationTime(b);
  if (ra !== rb) return rb - ra;
  return a.tabId - b.tabId;
}

/**
 * Picks the YouTube tab capture should follow.
 *
 * Emphasizes "the active tab that is playing":
 * 1. A playing active tab (preferring `preferredTabId` when it is playing and active).
 * 2. If no active tab is playing: `preferredTabId` if playing.
 * 3. Then `capturedTabId` if still playing (keep the current capture).
 * 4. Then the most recently activated playing tab (lastActivatedAt desc, tabId asc).
 * 5. If nothing is playing: `null` when `requirePlaying`, otherwise fall back to
 *    `preferredTabId` (if YouTube), the active YouTube tab, then `capturedTabId`.
 */
export function choosePlaybackTab(
  tabs: readonly PlaybackTabInfo[],
  opts: { preferredTabId?: number | null; capturedTabId?: number | null; requirePlaying?: boolean } = {},
): PlaybackTabInfo | null {
  const preferredTabId = opts.preferredTabId ?? null;
  const capturedTabId = opts.capturedTabId ?? null;
  const requirePlaying = opts.requirePlaying === true;

  const youtubeTabs = (Array.isArray(tabs) ? tabs : []).filter(isYouTubePlaybackTab);
  const findById = (tabId: number | null): PlaybackTabInfo | null =>
    tabId === null ? null : youtubeTabs.find((tab) => tab.tabId === tabId) ?? null;
  const playing = youtubeTabs.filter((tab) => tab.audible === true);

  // 1. Active playing tab, preferring the preferred tab when it qualifies.
  const preferred = findById(preferredTabId);
  if (preferred && preferred.audible === true && preferred.active) return preferred;
  const activePlaying = playing.filter((tab) => tab.active).sort(byRecency);
  if (activePlaying.length > 0) return activePlaying[0] ?? null;

  // 2. Preferred tab if it is playing (even if not active).
  if (preferred && preferred.audible === true) return preferred;

  // 3. Keep the captured tab while it is still audible.
  const captured = findById(capturedTabId);
  if (captured && captured.audible === true) return captured;

  // 4. Most recently activated playing tab.
  if (playing.length > 0) return playing.slice().sort(byRecency)[0] ?? null;

  // 5. Nothing playing: optional fallback.
  if (requirePlaying) return null;
  if (preferred) return preferred;
  const active = youtubeTabs.filter((tab) => tab.active).sort(byRecency)[0];
  if (active) return active;
  if (captured) return captured;
  return null;
}
