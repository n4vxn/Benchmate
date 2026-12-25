/**
 * Pure visibility helpers for the session library.
 *
 * Short / casual playback (Shorts, quick previews) should not clutter the
 * dashboard. A session is visible when it has a saved note OR has buffered at
 * least `SESSION_VISIBILITY_THRESHOLD_SECONDS` of audio. Hidden sessions are
 * NOT deleted: they stay in IndexedDB so returning to the video resumes the
 * same session and it reappears automatically once it qualifies.
 */

import { SESSION_VISIBILITY_THRESHOLD_SECONDS } from './constants';
import type { LibraryData, PlaylistLibraryGroup, SessionLibraryItem } from './types';

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function normalizeThreshold(thresholdSeconds: number): number {
  return typeof thresholdSeconds === 'number' && Number.isFinite(thresholdSeconds)
    ? Math.max(0, thresholdSeconds)
    : SESSION_VISIBILITY_THRESHOLD_SECONDS;
}

/** True when a session should appear in the library (has a note or enough buffered audio). */
export function isSessionVisible(
  session: Pick<SessionLibraryItem, 'noteCount' | 'totalBufferedSeconds'>,
  thresholdSeconds: number = SESSION_VISIBILITY_THRESHOLD_SECONDS,
): boolean {
  const threshold = normalizeThreshold(thresholdSeconds);
  if (threshold <= 0) return true;
  if (finiteOrZero(session.noteCount) > 0) return true;
  return finiteOrZero(session.totalBufferedSeconds) >= threshold;
}

/**
 * Returns a display-ready copy of the library containing only visible sessions.
 * Playlist groups with no visible sessions are dropped; playlist records keep
 * their original fields (including `videoIds`, which may still reference hidden
 * session ids). The input library is never mutated.
 */
export function filterLibraryForDisplay(
  library: LibraryData,
  thresholdSeconds: number = SESSION_VISIBILITY_THRESHOLD_SECONDS,
): LibraryData {
  const groups = Array.isArray(library.playlists) ? library.playlists : [];
  const playlists: PlaylistLibraryGroup[] = [];
  for (const group of groups) {
    const sessions = (Array.isArray(group.sessions) ? group.sessions : []).filter((session) =>
      isSessionVisible(session, thresholdSeconds),
    );
    if (sessions.length === 0) continue;
    const rawPlaylist = group.playlist;
    playlists.push({
      playlist: {
        ...rawPlaylist,
        videoIds: Array.isArray(rawPlaylist.videoIds) ? rawPlaylist.videoIds.slice() : [],
      },
      sessions,
    });
  }

  const standalone = (Array.isArray(library.standalone) ? library.standalone : []).filter((session) =>
    isSessionVisible(session, thresholdSeconds),
  );

  return {
    ...library,
    playlists,
    standalone,
    generatedAt: new Date().toISOString(),
  };
}

/** Number of sessions hidden from display by the visibility threshold. */
export function countHiddenSessions(
  library: LibraryData,
  thresholdSeconds: number = SESSION_VISIBILITY_THRESHOLD_SECONDS,
): number {
  let hidden = 0;
  for (const group of Array.isArray(library.playlists) ? library.playlists : []) {
    for (const session of Array.isArray(group.sessions) ? group.sessions : []) {
      if (!isSessionVisible(session, thresholdSeconds)) hidden += 1;
    }
  }
  for (const session of Array.isArray(library.standalone) ? library.standalone : []) {
    if (!isSessionVisible(session, thresholdSeconds)) hidden += 1;
  }
  return hidden;
}
