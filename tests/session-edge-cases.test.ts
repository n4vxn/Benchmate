import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { chunkIdFor } from '../src/shared/ids';
import {
  countHiddenSessions,
  filterLibraryForDisplay,
  isSessionVisible,
} from '../src/shared/session-filter';
import { choosePlaybackTab, isYouTubePlaybackTab, type PlaybackTabInfo } from '../src/shared/playback-tabs';
import type { LibraryData, PlaylistLibraryGroup, SessionLibraryItem, VideoMetadata } from '../src/shared/types';
import {
  ensureSessionForVideo,
  getLibraryData,
  recomputeSessionStats,
  storeAudioChunk,
} from '../src/storage/repository';
import {
  answerLibraryQuestion,
  loadRecentSessions,
  loadReviewItems,
  loadVisibleLibrary,
} from '../src/workspace/data';
import { seedDemoLibrary } from '../src/workspace/data/demoData';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

function makeItem(id: string, overrides: Partial<SessionLibraryItem> = {}): SessionLibraryItem {
  const iso = '2026-01-01T00:00:00.000Z';
  return {
    id: `session_${id}`,
    videoId: id,
    playlistId: null,
    playlistIndex: null,
    title: `Video ${id}`,
    channel: 'Channel',
    url: `https://www.youtube.com/watch?v=${id}`,
    duration: 300,
    status: 'noted',
    watchedRanges: [],
    totalBufferedSeconds: 0,
    description: '',
    chapters: [],
    createdAt: iso,
    updatedAt: iso,
    chunkCount: 0,
    frameCount: 0,
    noteCount: 0,
    latestNoteVersion: null,
    ...overrides,
  };
}

function makePlaylistGroup(id: string, videoIds: string[], sessions: SessionLibraryItem[]): PlaylistLibraryGroup {
  return {
    playlist: {
      id,
      title: `Playlist ${id}`,
      channel: 'Channel',
      videoIds,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    sessions,
  };
}

function makeTab(tabId: number, overrides: Partial<PlaybackTabInfo> = {}): PlaybackTabInfo {
  return {
    tabId,
    windowId: 1,
    active: false,
    audible: false,
    url: `https://www.youtube.com/watch?v=video${String(tabId).padStart(6, '0')}`,
    title: `Tab ${tabId}`,
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* Session visibility threshold                                               */
/* -------------------------------------------------------------------------- */

describe('session visibility helpers', () => {
  it('isSessionVisible: noteCount > 0 overrides the threshold; otherwise buffered seconds must reach it', () => {
    expect(isSessionVisible({ noteCount: 0, totalBufferedSeconds: 0 }, 20)).toBe(false);
    expect(isSessionVisible({ noteCount: 0, totalBufferedSeconds: 19.99 }, 20)).toBe(false);
    expect(isSessionVisible({ noteCount: 0, totalBufferedSeconds: 20 }, 20)).toBe(true);
    expect(isSessionVisible({ noteCount: 0, totalBufferedSeconds: 45 }, 20)).toBe(true);
    expect(isSessionVisible({ noteCount: 1, totalBufferedSeconds: 2 }, 20)).toBe(true);
    expect(isSessionVisible({ noteCount: 0, totalBufferedSeconds: 5 }, 5)).toBe(true);
    expect(isSessionVisible({ noteCount: 0, totalBufferedSeconds: 4.9 }, 5)).toBe(false);
    // The default threshold is 0, which disables gating entirely.
    expect(isSessionVisible({ noteCount: 0, totalBufferedSeconds: 0 })).toBe(true);
    expect(isSessionVisible({ noteCount: 0, totalBufferedSeconds: 0 }, 0)).toBe(true);
  });

  it('filterLibraryForDisplay drops hidden sessions, drops empty playlists, and keeps raw playlist videoIds', () => {
    const hiddenStandalone = makeItem('hiddenStandalone1', { totalBufferedSeconds: 6, chunkCount: 3 });
    const visibleStandaloneByNote = makeItem('visibleByNote001', { totalBufferedSeconds: 4, noteCount: 1, latestNoteVersion: 1 });
    const visibleStandaloneByTime = makeItem('visibleByTime001', { totalBufferedSeconds: 24, chunkCount: 12 });

    const hiddenPlaylistSession = makeItem('hiddenPlaylist01', { playlistId: 'PL_MIXED', totalBufferedSeconds: 8, chunkCount: 4 });
    const visiblePlaylistSession = makeItem('visiblePlaylist1', { playlistId: 'PL_MIXED', totalBufferedSeconds: 30, chunkCount: 15, noteCount: 1 });
    const hiddenOnlyPlaylistSession = makeItem('hiddenPlaylist02', { playlistId: 'PL_HIDDEN', totalBufferedSeconds: 2, chunkCount: 1 });

    const library: LibraryData = {
      playlists: [
        makePlaylistGroup('PL_MIXED', ['hiddenPlaylist01', 'visiblePlaylist1'], [hiddenPlaylistSession, visiblePlaylistSession]),
        makePlaylistGroup('PL_HIDDEN', ['hiddenPlaylist02'], [hiddenOnlyPlaylistSession]),
      ],
      standalone: [hiddenStandalone, visibleStandaloneByNote, visibleStandaloneByTime],
      generatedAt: '2026-01-01T00:00:00.000Z',
    };
    const snapshot = JSON.stringify(library);

    const filtered = filterLibraryForDisplay(library, 20);

    expect(filtered.playlists).toHaveLength(1);
    expect(filtered.playlists[0]?.playlist.id).toBe('PL_MIXED');
    // Raw playlist fields (including hidden video ids) are preserved.
    expect(filtered.playlists[0]?.playlist.videoIds).toEqual(['hiddenPlaylist01', 'visiblePlaylist1']);
    expect(filtered.playlists[0]?.playlist.title).toBe('Playlist PL_MIXED');
    expect(filtered.playlists[0]?.sessions.map((s) => s.videoId)).toEqual(['visiblePlaylist1']);
    expect(filtered.standalone.map((s) => s.videoId)).toEqual(['visibleByNote001', 'visibleByTime001']);
    expect(filtered.generatedAt).not.toBe('2026-01-01T00:00:00.000Z');
    expect(Date.parse(filtered.generatedAt)).not.toBeNaN();

    // Input is untouched (no mutation, no shared playlist videoIds array).
    expect(JSON.stringify(library)).toBe(snapshot);
    expect(filtered.playlists[0]?.playlist.videoIds).not.toBe(library.playlists[0]?.playlist.videoIds);

    // Custom threshold: the 8s playlist session becomes visible at 8s.
    const lowered = filterLibraryForDisplay(library, 8);
    expect(lowered.playlists.map((g) => g.playlist.id)).toEqual(['PL_MIXED']);
    expect(lowered.playlists[0]?.sessions.map((s) => s.videoId)).toEqual(['hiddenPlaylist01', 'visiblePlaylist1']);
    expect(lowered.standalone.map((s) => s.videoId)).toEqual(['visibleByNote001', 'visibleByTime001']);
  });

  it('countHiddenSessions counts hidden playlist + standalone sessions without mutating input', () => {
    const library: LibraryData = {
      playlists: [
        makePlaylistGroup('PL_ONE', ['a', 'b'], [
          makeItem('a', { playlistId: 'PL_ONE', totalBufferedSeconds: 3 }),
          makeItem('b', { playlistId: 'PL_ONE', totalBufferedSeconds: 21 }),
        ]),
        makePlaylistGroup('PL_TWO', ['c'], [makeItem('c', { playlistId: 'PL_TWO', totalBufferedSeconds: 0 })]),
      ],
      standalone: [
        makeItem('d', { totalBufferedSeconds: 0, noteCount: 1 }),
        makeItem('e', { totalBufferedSeconds: 10 }),
      ],
      generatedAt: '2026-01-01T00:00:00.000Z',
    };
    expect(countHiddenSessions(library, 20)).toBe(3);
    expect(countHiddenSessions(library, 10)).toBe(2);
    expect(countHiddenSessions(library, 0)).toBe(0);
    expect(countHiddenSessions(library)).toBe(0);
  });

  it('data layer excludes hidden sessions from visible library, recents, review and library chat without re-seeding', async () => {
    const video: VideoMetadata = {
      videoId: 'hiddenData001',
      title: 'Hidden Tiny Session',
      channel: 'Channel',
      url: 'https://www.youtube.com/watch?v=hiddenData001',
      duration: 120,
      playlistId: null,
      playlistTitle: null,
      playlistIndex: null,
      description: '',
      chapters: [],
      source: 'watch',
    };
    const { session } = await ensureSessionForVideo(video);
    const runId = 'run_hidden';
    for (let seq = 1; seq <= 3; seq += 1) {
      await storeAudioChunk({
        id: chunkIdFor(session.id, runId, seq),
        sessionId: session.id,
        runId,
        seq,
        startTime: (seq - 1) * 2,
        endTime: seq * 2,
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm;codecs=opus' }),
        mimeType: 'audio/webm;codecs=opus',
        byteSize: 3,
        createdAt: new Date().toISOString(),
      });
    }
    await recomputeSessionStats(session.id, { touch: false });

    // With the default threshold of 0, short sessions stay visible in the library.
    expect((await getLibraryData()).standalone).toHaveLength(1);
    expect((await loadVisibleLibrary()).standalone).toHaveLength(1);
    expect(await loadRecentSessions(6)).toHaveLength(1);
    expect(await loadReviewItems()).toEqual([]);
    const chat = await answerLibraryQuestion('summarize my library');
    expect(chat.citations).toEqual([]);
    expect(chat.text.toLowerCase()).toContain('1 session');

    // Seeding checks the raw library, so a hidden session prevents re-seeding.
    expect(await seedDemoLibrary()).toBe(false);
    expect((await getLibraryData()).standalone).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Multi-tab playback arbitration                                             */
/* -------------------------------------------------------------------------- */

describe('isYouTubePlaybackTab / choosePlaybackTab', () => {
  it('isYouTubePlaybackTab accepts only YouTube video URLs', () => {
    expect(isYouTubePlaybackTab(makeTab(1, { url: 'https://www.youtube.com/watch?v=abcdefghijk' }))).toBe(true);
    expect(isYouTubePlaybackTab(makeTab(1, { url: 'https://www.youtube.com/shorts/abcdefghijk' }))).toBe(true);
    expect(isYouTubePlaybackTab(makeTab(1, { url: 'https://www.youtube.com/' }))).toBe(false);
    expect(isYouTubePlaybackTab(makeTab(1, { url: 'https://example.com/watch?v=abcdefghijk' }))).toBe(false);
    expect(isYouTubePlaybackTab(makeTab(1, { url: undefined }))).toBe(false);
  });

  it('prefers the active playing tab over audible background tabs and a captured background tab', () => {
    const activePlaying = makeTab(1, { active: true, audible: true });
    const capturedBackground = makeTab(2, { audible: true, lastActivatedAt: 500 });
    const chosen = choosePlaybackTab([activePlaying, capturedBackground], { capturedTabId: 2 });
    expect(chosen?.tabId).toBe(1);
  });

  it('selects the active tab among two audible tabs', () => {
    const background = makeTab(3, { audible: true, lastActivatedAt: 900 });
    const active = makeTab(4, { active: true, audible: true, lastActivatedAt: 100 });
    expect(choosePlaybackTab([background, active])?.tabId).toBe(4);
  });

  it('prefers preferredTabId when it is playing and active', () => {
    const activeA = makeTab(1, { active: true, audible: true });
    const activeB = makeTab(2, { active: true, audible: true, lastActivatedAt: 1000 });
    // Normally the most recent active wins, but the explicit preference wins when it qualifies.
    expect(choosePlaybackTab([activeA, activeB], { preferredTabId: 1 })?.tabId).toBe(1);
  });

  it('keeps the captured tab when its still audible and no active tab is playing', () => {
    const activeSilent = makeTab(1, { active: true, audible: false });
    const captured = makeTab(2, { audible: true, lastActivatedAt: 100 });
    const newerOther = makeTab(3, { audible: true, lastActivatedAt: 900 });
    expect(choosePlaybackTab([activeSilent, captured, newerOther], { preferredTabId: 1, capturedTabId: 2 })?.tabId).toBe(2);
    // Same without an explicit preferred tab: the captured tab still stays.
    expect(choosePlaybackTab([activeSilent, captured, newerOther], { capturedTabId: 2 })?.tabId).toBe(2);
  });

  it('selects preferredTabId when it is playing even if the active tab is not playing', () => {
    const activeSilent = makeTab(1, { active: true, audible: false });
    const preferred = makeTab(2, { audible: true, lastActivatedAt: 100 });
    const captured = makeTab(3, { audible: true, lastActivatedAt: 900 });
    expect(choosePlaybackTab([activeSilent, preferred, captured], { preferredTabId: 2, capturedTabId: 3 })?.tabId).toBe(2);
    // Preferred is non-YouTube: ignored as a candidate.
    const preferredNonYouTube = makeTab(2, { audible: true, url: 'https://example.com/page' });
    expect(choosePlaybackTab([activeSilent, preferredNonYouTube, captured], { preferredTabId: 2, capturedTabId: 3 })?.tabId).toBe(3);
  });

  it('falls back to the most recently activated playing tab with deterministic ties', () => {
    const older = makeTab(5, { audible: true, lastActivatedAt: 100 });
    const newer = makeTab(6, { audible: true, lastActivatedAt: 200 });
    const activeSilent = makeTab(1, { active: true, audible: false });
    expect(choosePlaybackTab([older, activeSilent, newer])?.tabId).toBe(6);

    // Equal activation time (or no activation time): lower tabId wins.
    const tieA = makeTab(9, { audible: true, lastActivatedAt: 100 });
    const tieB = makeTab(3, { audible: true, lastActivatedAt: 100 });
    expect(choosePlaybackTab([tieA, tieB])?.tabId).toBe(3);
    const noTimeA = makeTab(8, { audible: true });
    const noTimeB = makeTab(2, { audible: true });
    expect(choosePlaybackTab([noTimeA, noTimeB])?.tabId).toBe(2);
    // Order of input must not matter.
    expect(choosePlaybackTab([tieB, tieA])?.tabId).toBe(3);
  });

  it('requirePlaying returns null when nothing is audible; otherwise falls back deterministically', () => {
    const activeSilent = makeTab(1, { active: true, audible: false });
    const backgroundSilent = makeTab(2, { audible: false });
    expect(choosePlaybackTab([activeSilent, backgroundSilent], { requirePlaying: true })).toBeNull();
    expect(choosePlaybackTab([], { requirePlaying: true })).toBeNull();

    // Fallback order: preferred (YouTube) -> active YouTube -> captured.
    expect(choosePlaybackTab([activeSilent, backgroundSilent], { preferredTabId: 2 })?.tabId).toBe(2);
    const preferred = makeTab(3, { audible: false });
    expect(choosePlaybackTab([activeSilent, backgroundSilent, preferred], { preferredTabId: 3 })?.tabId).toBe(3);
    expect(choosePlaybackTab([activeSilent, backgroundSilent], { capturedTabId: 2 })?.tabId).toBe(1);
    expect(choosePlaybackTab([backgroundSilent], { capturedTabId: 2 })?.tabId).toBe(2);
    expect(choosePlaybackTab([backgroundSilent])).toBeNull();
  });

  it('ignores non-YouTube tabs even when they are active and audible', () => {
    const activeNonYouTube = makeTab(1, { active: true, audible: true, url: 'https://example.com/video' });
    const youtubeBackground = makeTab(2, { audible: true, lastActivatedAt: 100 });
    const youtubeSilent = makeTab(3, { active: false, audible: false });
    expect(choosePlaybackTab([activeNonYouTube, youtubeBackground, youtubeSilent])?.tabId).toBe(2);
    expect(
      choosePlaybackTab([activeNonYouTube, youtubeSilent], { preferredTabId: 1, requirePlaying: true }),
    ).toBeNull();
    // A non-YouTube preferred tab is never chosen in the no-playing fallback either.
    expect(choosePlaybackTab([activeNonYouTube, youtubeSilent], { preferredTabId: 1 })).toBeNull();
    const youtubeActiveSilent = makeTab(3, { active: true, audible: false });
    expect(choosePlaybackTab([activeNonYouTube, youtubeActiveSilent], { preferredTabId: 1 })?.tabId).toBe(3);
  });
});
