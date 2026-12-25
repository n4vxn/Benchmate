import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AudioChunkRecord, VideoMetadata } from '../src/shared/types';
import {
  addChatMessage,
  addFrame,
  addQuizCards,
  addSessionConcept,
  clearAllData,
  clearChatMessages,
  deleteChatMessage,
  deleteNoteVersion,
  deletePlaylist,
  deleteQuizCard,
  deleteSession,
  ensureSessionForVideo,
  getChatMessages,
  getFramesForSession,
  getLibraryData,
  getNotesForSession,
  getPlaylist,
  getQuizCardsForSession,
  getSession,
  getSessionDetail,
  removeSessionConcept,
  renamePlaylist,
  renameSession,
  saveNote,
  setSessionConcepts,
  storeAudioChunk,
  updateNoteContent,
  updateQuizCard,
  updateQuizCardStatus,
} from '../src/storage/repository';

function makeVideo(id: string, overrides: Partial<VideoMetadata> = {}): VideoMetadata {
  return {
    videoId: id,
    title: `Video ${id}`,
    channel: 'Channel',
    url: `https://www.youtube.com/watch?v=${id}`,
    duration: 120,
    playlistId: null,
    playlistTitle: null,
    playlistIndex: null,
    description: '',
    chapters: [],
    source: 'watch',
    ...overrides,
  };
}

const now = '2026-01-02T03:04:05.000Z';

async function addNote(sessionId: string, overrides: Partial<Parameters<typeof saveNote>[0]> = {}) {
  return saveNote({
    sessionId,
    title: 'Note',
    contentMarkdown: '# Note\n\nBody',
    timelineEntries: [],
    reviewQuestions: [],
    status: 'draft',
    provider: 'mock',
    chunkCount: 1,
    keptMomentCount: 1,
    skippedMomentCount: 0,
    frameIds: [],
    language: 'en-IN',
    ...overrides,
  });
}

beforeEach(async () => {
  await clearAllData();
});

describe('session sourceType & concepts', () => {
  it('normalizes sourceType from metadata/url and exposes normalized concepts', async () => {
    await ensureSessionForVideo(makeVideo('yt00000001', { sourceType: 'youtube' }));
    const generic = await ensureSessionForVideo(
      makeVideo('web_abc123', {
        url: 'https://course.example/lesson/1',
        channel: 'Course Site',
        sourceType: 'generic',
        source: 'unknown',
      }),
    );
    const audioOnly = await ensureSessionForVideo(
      makeVideo('web_def456', {
        url: 'https://podcast.example/ep/9',
        channel: 'Podcast Site',
        sourceType: 'audio-only',
        source: 'unknown',
      }),
    );

    expect((await getSession('session_yt00000001'))?.sourceType).toBe('youtube');
    expect(generic.session.sourceType).toBe('generic');
    expect(generic.session.concepts).toEqual([]);
    expect(audioOnly.session.sourceType).toBe('audio-only');

    await setSessionConcepts(generic.session.id, ['  #Caching ', 'Redis', 'redis', '']);
    const stored = await addSessionConcept(generic.session.id, 'Consistent Hashing');
    expect(stored?.concepts).toEqual(['caching', 'redis', 'consistent hashing']);
    const removed = await removeSessionConcept(generic.session.id, 'REDIS');
    expect(removed?.concepts).toEqual(['caching', 'consistent hashing']);

    const library = await getLibraryData();
    const item = library.standalone.find((entry) => entry.id === generic.session.id);
    expect(item?.sourceType).toBe('generic');
    expect(item?.concepts).toEqual(['caching', 'consistent hashing']);
  });
});

describe('note version CRUD, concepts and quiz piggyback', () => {
  it('saves concepts + quiz alongside a note, merges concepts, and preserves quiz status on regeneration', async () => {
    const { session } = await ensureSessionForVideo(makeVideo('note0000001'));
    await addSessionConcept(session.id, 'manual tag');

    const noteV1 = await addNote(session.id, {
      concepts: ['Caching', 'Redis'],
      reviewQuestions: [{ question: 'What is LRU?', timestamp: 12 }],
      quiz: [
        { question: 'What is LRU?', answer: 'Least recently used.', timestampSec: 12 },
        { question: 'Why consistent hashing?', answer: 'Fewer keys move.', timestampSec: 30 },
      ],
    });
    expect(noteV1.version).toBe(1);

    let cards = await getQuizCardsForSession(session.id);
    expect(cards).toHaveLength(2);
    expect(cards.map((card) => [card.question, card.answer, card.timestampSec, card.status])).toEqual([
      ['What is LRU?', 'Least recently used.', 12, 'new'],
      ['Why consistent hashing?', 'Fewer keys move.', 30, 'new'],
    ]);
    expect((await getSession(session.id))?.concepts).toEqual(['manual tag', 'caching', 'redis']);

    const lruId = cards[0]!.id;
    const gotIt = await updateQuizCardStatus(lruId, 'got_it');
    expect(gotIt?.status).toBe('got_it');
    expect((await updateQuizCardStatus(lruId, 'review'))?.status).toBe('review');

    // Regenerating with the same question preserves its status; new questions are added.
    const noteV2 = await addNote(session.id, {
      concepts: ['caching', 'consistent hashing'],
      quiz: [
        { question: 'What is LRU?', answer: 'Updated answer.', timestampSec: 12 },
        { question: 'What is a cache hit ratio?', answer: 'Hits / (hits + misses).', timestampSec: 45 },
      ],
    });
    expect(noteV2.version).toBe(2);
    cards = await getQuizCardsForSession(session.id);
    expect(cards).toHaveLength(3);
    const lru = cards.find((card) => card.id === lruId);
    expect(lru?.status).toBe('review');
    expect(lru?.answer).toBe('Updated answer.');
    expect(cards.find((card) => card.question === 'What is a cache hit ratio?')?.status).toBe('new');
    expect((await getSession(session.id))?.concepts).toEqual([
      'manual tag',
      'caching',
      'redis',
      'consistent hashing',
    ]);
  });

  it('adds quiz cards without duplicating existing questions and edits/deletes cards', async () => {
    const { session } = await ensureSessionForVideo(makeVideo('quiz0000001'));
    const added = await addQuizCards(session.id, [
      { question: 'Q1?', answer: 'A1', timestampSec: 5 },
      { question: 'Q2?', answer: 'A2' },
    ]);
    expect(added).toHaveLength(2);

    // Re-adding Q1 is ignored; Q3 is added.
    const more = await addQuizCards(session.id, [
      { question: 'Q1?', answer: 'different' },
      { question: 'Q3?', answer: 'A3', timestampSec: 9 },
    ]);
    expect(more.map((card) => card.question)).toEqual(['Q3?']);

    const updated = await updateQuizCard(added[0]!.id, { question: 'Q1 edited?', answer: 'A1 edited' });
    expect(updated?.question).toBe('Q1 edited?');
    expect(updated?.answer).toBe('A1 edited');

    expect(await deleteQuizCard(added[1]!.id)).toBe(true);
    expect(await deleteQuizCard(added[1]!.id)).toBe(false);
    const remaining = await getQuizCardsForSession(session.id);
    expect(remaining.map((card) => card.question).sort()).toEqual(['Q1 edited?', 'Q3?']);

    // addQuizCards on a missing session is a safe no-op.
    expect(await addQuizCards('session_missing', [{ question: 'X?' }])).toEqual([]);
  });

  it('renames sessions and edits/clears/deletes note versions', async () => {
    const { session } = await ensureSessionForVideo(makeVideo('edit0000001'));
    const note = await addNote(session.id, { contentMarkdown: '# Generated' });

    const renamed = await renameSession(session.id, '  My renamed lecture  ');
    expect(renamed?.title).toBe('My renamed lecture');
    expect(await renameSession(session.id, '   ')).toBeNull();
    expect(await renameSession('session_missing', 'X')).toBeNull();

    const edited = await updateNoteContent(note.id, { userEditedMarkdown: '# My edit', title: 'Edited title' });
    expect(edited?.userEditedMarkdown).toBe('# My edit');
    expect(edited?.contentMarkdown).toBe('# Generated'); // generated content preserved
    expect(edited?.title).toBe('Edited title');
    expect((await getNotesForSession(session.id))[0]?.userEditedMarkdown).toBe('# My edit');

    const cleared = await updateNoteContent(note.id, { userEditedMarkdown: null });
    expect(cleared?.userEditedMarkdown).toBeUndefined();
    expect(await updateNoteContent('missing', { userEditedMarkdown: 'x' })).toBeNull();

    expect(await deleteNoteVersion(note.id)).toBe(true);
    expect(await deleteNoteVersion(note.id)).toBe(false);
    expect(await getNotesForSession(session.id)).toEqual([]);
  });
});

describe('playlist & session destructive CRUD', () => {
  it('renames playlists, detaches sessions on playlist delete, and cascades session deletion', async () => {
    const a = await ensureSessionForVideo(makeVideo('pl00000001', { playlistId: 'PL_test', playlistTitle: 'Old Playlist', playlistIndex: 1 }));
    const b = await ensureSessionForVideo(makeVideo('pl00000002', { playlistId: 'PL_test', playlistTitle: 'Old Playlist', playlistIndex: 2 }));

    expect((await renamePlaylist('PL_test', 'New Playlist'))?.title).toBe('New Playlist');
    expect((await getPlaylist('PL_test'))?.title).toBe('New Playlist');
    expect(await renamePlaylist('PL_test', '  ')).toBeNull();

    // Give session A a chunk, frame, note and quiz card, then delete it.
    const chunk: AudioChunkRecord = {
      id: `${a.session.id}__run__000001`,
      sessionId: a.session.id,
      runId: 'run',
      seq: 1,
      startTime: 0,
      endTime: 2,
      blob: new Blob(['audio']),
      mimeType: 'audio/webm',
      byteSize: 5,
      createdAt: now,
    };
    await storeAudioChunk(chunk);
    const frame = await addFrame({
      sessionId: a.session.id,
      timestamp: 1,
      dataUrl: 'data:image/jpeg;base64,AAAA',
      mimeType: 'image/jpeg',
      width: 100,
      height: 50,
      triggerReason: 'manual',
    });
    await addNote(a.session.id, { quiz: [{ question: 'Q?', answer: 'A' }] });
    expect(await getFramesForSession(a.session.id)).toHaveLength(1);
    expect(await getQuizCardsForSession(a.session.id)).toHaveLength(1);

    expect(await deleteSession(a.session.id)).toBe(true);
    expect(await deleteSession(a.session.id)).toBe(false);
    expect(await getSession(a.session.id)).toBeNull();
    expect(await getFramesForSession(a.session.id)).toEqual([]);
    expect(await getQuizCardsForSession(a.session.id)).toEqual([]);
    expect((await getSessionDetail(a.session.id))).toBeNull();
    expect(await getPlaylist('PL_test')).not.toBeNull();
    expect((await getPlaylist('PL_test'))?.videoIds).toEqual(['pl00000002']);
    expect(frame.width).toBe(100);

    // Deleting the last session in the playlist removes the emptied playlist record.
    expect(await deleteSession(b.session.id)).toBe(true);
    expect(await getPlaylist('PL_test')).toBeNull();

    // Playlist delete keeps its sessions as standalone.
    const c = await ensureSessionForVideo(makeVideo('pl00000003', { playlistId: 'PL_keep', playlistTitle: 'Keep', playlistIndex: 1 }));
    expect(await deletePlaylist('PL_keep')).toBe(true);
    expect(await deletePlaylist('PL_keep')).toBe(false);
    const detached = await getSession(c.session.id);
    expect(detached?.playlistId).toBeNull();
    expect(detached?.playlistIndex).toBeNull();
    const library = await getLibraryData();
    expect(library.standalone.some((item) => item.id === c.session.id)).toBe(true);
  });
});

describe('chat message persistence', () => {
  it('stores session and global messages separately, supports delete and clear', async () => {
    const { session } = await ensureSessionForVideo(makeVideo('chat0000001'));
    const user = await addChatMessage({ scope: 'session', sessionId: session.id, role: 'user', content: 'What is caching?' });
    const assistant = await addChatMessage({
      scope: 'session',
      sessionId: session.id,
      role: 'assistant',
      content: 'Caching stores hot data.',
      citations: [{ sessionId: session.id, sessionTitle: 'Video chat0000001', startTime: 12, label: '12s' }],
    });
    await addChatMessage({ scope: 'global', role: 'user', content: 'Global question' });
    await addChatMessage({ scope: 'session', sessionId: 'session_other', role: 'user', content: 'Other session' });

    const sessionMessages = await getChatMessages('session', session.id);
    expect(sessionMessages.map((m) => [m.role, m.content])).toEqual([
      ['user', 'What is caching?'],
      ['assistant', 'Caching stores hot data.'],
    ]);
    expect(sessionMessages[1]?.citations).toEqual([
      { sessionId: session.id, sessionTitle: 'Video chat0000001', startTime: 12, label: '12s' },
    ]);
    expect(user.scope).toBe('session');
    expect(assistant.sessionId).toBe(session.id);

    const globalMessages = await getChatMessages('global');
    expect(globalMessages.map((m) => m.content)).toEqual(['Global question']);
    expect(globalMessages[0]?.sessionId).toBeNull();

    expect(await deleteChatMessage(user.id)).toBe(true);
    expect(await deleteChatMessage(user.id)).toBe(false);
    expect((await getChatMessages('session', session.id)).map((m) => m.role)).toEqual(['assistant']);

    expect(await clearChatMessages('session', session.id)).toBe(1);
    expect(await getChatMessages('session', session.id)).toEqual([]);
    // Other scopes/sessions are untouched.
    expect(await getChatMessages('global')).toHaveLength(1);
    expect(await getChatMessages('session', 'session_other')).toHaveLength(1);

    expect(await clearChatMessages('global')).toBe(1);
    expect(await getChatMessages('global')).toEqual([]);
    expect(await clearChatMessages('session', null)).toBe(0);
    await expect(addChatMessage({ scope: 'session', sessionId: null, role: 'user', content: 'x' })).rejects.toThrow();
    await expect(addChatMessage({ scope: 'global', role: 'user', content: '   ' })).rejects.toThrow();
  });
});
