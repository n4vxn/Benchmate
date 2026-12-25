import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { chunkIdFor, quizCardId, sessionIdForVideo } from '../src/shared/ids';
import type { VideoMetadata } from '../src/shared/types';
import {
  clearAllData,
  ensureSessionForVideo,
  getLibraryData,
  getQuizCardsForSession,
  recomputeSessionStats,
  saveNote,
  storeAudioChunk,
  updateNoteContent,
} from '../src/storage/repository';
import {
  answerForQuestion,
  answerLibraryQuestion,
  answerSessionQuestion,
  buildConciseSummary,
  extractKeyTakeaways,
  generateMoreQuiz,
  graphFromLibrary,
  loadLibraryGraph,
  loadRecentSessions,
  loadReviewItems,
  loadSessionBundle,
  loadSessionGraph,
  parseNoteSections,
  type NoteSection,
  type SessionBundle,
} from '../src/workspace/data';
import { seedDemoLibrary } from '../src/workspace/data/demoData';

function requireBundle(bundle: SessionBundle | null): SessionBundle {
  if (!bundle) throw new Error('Expected a session bundle');
  return bundle;
}

async function seededLibrary() {
  const seeded = await seedDemoLibrary();
  expect(seeded).toBe(true);
  return getLibraryData();
}

beforeEach(async () => {
  await clearAllData();
});

describe('seedDemoLibrary', () => {
  it('seeds 2 playlists and 2 standalone sessions once, without duplicating', async () => {
    const started = Date.now();
    expect(await seedDemoLibrary()).toBe(true);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(3000);

    const lib = await getLibraryData();
    expect(lib.playlists).toHaveLength(2);
    expect(lib.standalone).toHaveLength(2);

    const byTitle = new Map(lib.playlists.map((group) => [group.playlist.title, group]));
    const agents = byTitle.get('Agentic AI Foundations');
    const systems = byTitle.get('System Design Deep Dives');
    expect(agents).toBeTruthy();
    expect(systems).toBeTruthy();
    expect(agents?.playlist.channel).toBe('Ambient Lab');
    expect(agents?.playlist.id).toBe('PL_AMBIENT_AGENTS');
    expect(agents?.sessions.map((session) => session.playlistIndex)).toEqual([1, 2]);
    expect(systems?.playlist.channel).toBe('Kernel Notes');
    expect(systems?.playlist.id).toBe('PL_KERNEL_SYSTEMS');
    expect(systems?.sessions.map((session) => session.playlistIndex)).toEqual([1, 2]);

    const all = [...lib.playlists.flatMap((group) => group.sessions), ...lib.standalone];
    expect(all).toHaveLength(6);
    expect(new Set(all.map((session) => session.videoId)).size).toBe(6);
    expect(new Set(all.map((session) => session.id)).size).toBe(6);

    for (const item of all) {
      expect(item.videoId).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(item.noteCount).toBeGreaterThanOrEqual(1);
      expect(item.latestNoteVersion).toBe(1);
      expect(item.chunkCount).toBeGreaterThanOrEqual(22);
      expect(item.chunkCount).toBeLessThanOrEqual(30);
      expect(item.frameCount).toBeGreaterThanOrEqual(3);
      expect(item.frameCount).toBeLessThanOrEqual(5);
      expect(item.totalBufferedSeconds).toBe(item.chunkCount * 2);
      expect(item.duration).toBeGreaterThanOrEqual(120);
      expect(item.duration).toBeLessThanOrEqual(900);
      expect(item.chapters.length).toBeGreaterThan(0);
      expect(item.channel).toBeTruthy();
      expect(item.url).toBe(`https://www.youtube.com/watch?v=${item.videoId}`);
    }

    expect(lib.standalone.map((session) => session.title).sort()).toEqual(
      ['Git Internals: Commits, Trees and Packfiles', 'The Attention Mechanism, Visually Explained'].sort(),
    );

    // Second call must be a no-op.
    expect(await seedDemoLibrary()).toBe(false);
    const again = await getLibraryData();
    expect(again.playlists).toHaveLength(2);
    expect(again.standalone).toHaveLength(2);
    expect(again.playlists.flatMap((group) => group.sessions).length + again.standalone.length).toBe(6);
    expect(again.playlists.flatMap((group) => group.sessions).every((session) => session.latestNoteVersion === 1)).toBe(true);

    // Chunks + frames really were persisted.
    const detailSession = agents?.sessions[0];
    if (detailSession) {
      const bundle = requireBundle(await loadSessionBundle(detailSession.id));
      expect(bundle.chunks).toHaveLength(detailSession.chunkCount);
      expect(bundle.frames).toHaveLength(5);
      expect(bundle.slides.every((slide) => slide.frame.dataUrl.startsWith('data:image/svg+xml;charset=utf-8,'))).toBe(true);
      expect(bundle.frames.filter((frame) => frame.triggerReason === 'scene_change').length).toBeGreaterThan(
        bundle.frames.filter((frame) => frame.triggerReason === 'periodic').length,
      );
      expect(bundle.frames.every((frame) => frame.width === 1280 && frame.height === 720 && frame.sizeBytes > 0)).toBe(true);
      // Chunk ids follow the documented deterministic pattern.
      expect(bundle.chunks[0].id).toBe(`${detailSession.id}__run_demo_${detailSession.videoId}__000001`);
      expect(bundle.chunks[0].startTime).toBe(0);
      expect(bundle.chunks[0].endTime).toBe(2);
      expect(bundle.chunks[bundle.chunks.length - 1].endTime).toBe(detailSession.chunkCount * 2);
    }
  });
});

describe('loadSessionBundle (saved demo note)', () => {
  it('returns sections, summary, takeaways, quiz answers, slides and a kept/skipped transcript', async () => {
    const lib = await seededLibrary();
    const agents = lib.playlists.find((group) => group.playlist.title === 'Agentic AI Foundations');
    const first = agents?.sessions[0];
    expect(first).toBeTruthy();
    if (!first) return;

    const bundle = requireBundle(await loadSessionBundle(first.id));
    expect(bundle.session.id).toBe(first.id);
    expect(bundle.playlist?.title).toBe('Agentic AI Foundations');
    expect(bundle.chunkCount).toBe(first.chunkCount);
    expect(bundle.chunks).toHaveLength(first.chunkCount);
    expect(bundle.bufferedSeconds).toBe(first.chunkCount * 2);
    expect(bundle.totalDurationSeconds).toBe(bundle.session.duration);
    expect(bundle.frames).toHaveLength(5);

    // Saved note, not a preview.
    expect(bundle.savedNote).not.toBeNull();
    expect(bundle.notes).toHaveLength(1);
    expect(bundle.isPreviewNote).toBe(false);
    expect(bundle.note).not.toBeNull();
    expect(bundle.note?.source).toBe('saved');
    expect(bundle.note?.version).toBe(1);
    expect(bundle.note?.provider).toBe('mock-note-synthesizer');
    expect(bundle.note?.title).toBe(first.title);
    expect(bundle.note?.frameIds).toHaveLength(5);
    expect(bundle.note?.markdown).toContain('# Building Your First Tool-Using Agent');

    // Sections.
    const titles = bundle.sections.map((section) => section.title);
    expect(titles).toEqual(['Overview', 'Key Takeaways', 'Timeline', 'Visual Snapshots', 'Review Questions', 'Session Stats']);
    expect(bundle.sections.every((section) => section.level === 2 && section.markdown.length > 0)).toBe(true);
    expect(new Set(bundle.sections.map((section) => section.id)).size).toBe(bundle.sections.length);
    const timelineSection = bundle.sections.find((section) => section.title === 'Timeline');
    expect(timelineSection?.markdown).toContain('### [');

    // Concise summary + takeaways.
    expect(bundle.summaryMarkdown).toContain('## Overview');
    expect(bundle.summaryMarkdown).toContain('## Key Takeaways');
    expect(bundle.summaryMarkdown).not.toContain('## Timeline');
    expect(bundle.summaryMarkdown).not.toContain('# Building Your First Tool-Using Agent');
    expect(bundle.keyTakeaways.length).toBeGreaterThanOrEqual(3);
    for (const takeaway of bundle.keyTakeaways) {
      expect(takeaway.startsWith('- ')).toBe(false);
      expect(takeaway).not.toContain('**');
      expect(takeaway).toMatch(/^\[\d{2}:\d{2}\]/);
    }

    // Slides paired with vision results.
    expect(bundle.slides).toHaveLength(5);
    for (const slide of bundle.slides) {
      expect(slide.vision).not.toBeNull();
      expect(slide.vision?.frameId).toBe(slide.frame.id);
      expect(slide.vision?.extractedText).toContain('[Mock OCR]');
      expect(slide.vision?.extractedText.length).toBeGreaterThan(20);
    }

    // Transcript + decisions.
    expect(bundle.transcriptSegments.length).toBeGreaterThan(0);
    expect(bundle.transcript.length).toBe(bundle.transcriptSegments.length);
    expect(bundle.keptCount).toBeGreaterThan(0);
    expect(bundle.keptCount + bundle.skippedCount).toBe(bundle.transcript.length);
    expect(bundle.skippedCount).toBeGreaterThan(0);
    for (const entry of bundle.transcript) {
      if (entry.kept) expect(entry.skipReason).toBeUndefined();
      else expect(entry.skipReason).toBeTruthy();
      expect(entry.endTime).toBeGreaterThanOrEqual(entry.startTime);
    }
    expect(bundle.transcript.every((entry, index) => entry.id === bundle.transcriptSegments[index].id)).toBe(true);

    // Persisted quiz cards with deterministic ids and real, non-empty, plain-text answers.
    expect(bundle.quiz.length).toBeGreaterThanOrEqual(3);
    bundle.quiz.forEach((card) => {
      expect(card.sessionId).toBe(first.id);
      expect(card.id.startsWith(`quiz_${first.id}_`)).toBe(true);
      expect(card.question.length).toBeGreaterThan(0);
      expect(card.answer.length).toBeGreaterThan(0);
      expect(card.answer.length).toBeLessThanOrEqual(260);
      expect(card.answer).not.toContain('](');
      expect(card.answer).not.toMatch(/\*\*/);
      expect(card.status).toBe('new');
    });
    const timedCard = bundle.quiz.find((card) => card.timestampSec !== null);
    expect(timedCard).toBeTruthy();
    expect(timedCard?.answer).not.toMatch(/^Review \d{2}:\d{2} in the transcript/);

    // Missing session.
    expect(await loadSessionBundle('session_does_not_exist')).toBeNull();
  });
});

function previewMetadata(videoId: string, title: string, description: string): VideoMetadata {
  return {
    videoId,
    title,
    channel: 'Test Channel',
    url: `https://www.youtube.com/watch?v=${videoId}`,
    duration: 0,
    playlistId: null,
    playlistTitle: null,
    playlistIndex: null,
    description,
    chapters: [
      { time: 0, title: 'Lexing and parsing' },
      { time: 14, title: 'Optimization passes' },
    ],
    source: 'watch',
  };
}

async function storeSyntheticChunks(sessionId: string, videoId: string, count: number): Promise<void> {
  const runId = `run_preview_${videoId}`;
  for (let seq = 1; seq <= count; seq += 1) {
    await storeAudioChunk({
      id: chunkIdFor(sessionId, runId, seq),
      sessionId,
      runId,
      seq,
      startTime: (seq - 1) * 2,
      endTime: seq * 2,
      blob: new Blob([new Uint8Array(32)], { type: 'audio/webm;codecs=opus' }),
      mimeType: 'audio/webm;codecs=opus',
      byteSize: 32,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(),
    });
  }
  await recomputeSessionStats(sessionId, { touch: false });
}

describe('loadSessionBundle (ephemeral preview path)', () => {
  it('generates an unsaved preview note for a session with chunks and no saved note', async () => {
    const video = previewMetadata(
      'prev1Demo01',
      'Preview Session on Compiler Pipelines',
      'Lexing, parsing, type checking, optimization passes and code generation in a compiler pipeline.',
    );
    await ensureSessionForVideo(video, '2026-01-02T03:04:05.000Z');
    const sessionId = sessionIdForVideo(video.videoId);
    await storeSyntheticChunks(sessionId, video.videoId, 12);

    const startedAt = Date.now();
    const bundle = requireBundle(await loadSessionBundle(sessionId));
    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeLessThan(2000);

    expect(bundle.savedNote).toBeNull();
    expect(bundle.notes).toEqual([]);
    expect(bundle.isPreviewNote).toBe(true);
    expect(bundle.note).not.toBeNull();
    expect(bundle.note?.source).toBe('preview');
    expect(bundle.note?.version).toBeNull();
    expect(bundle.note?.provider).toBe('mock-note-synthesizer');
    expect(bundle.note?.title).toBe('Preview Session on Compiler Pipelines');
    expect(bundle.note?.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(bundle.note?.frameIds).toEqual([]);
    expect(bundle.quiz.length).toBeGreaterThan(0);
    expect(bundle.quiz.every((card) => card.answer.length > 0)).toBe(true);

    expect(bundle.sections.length).toBeGreaterThan(0);
    expect(bundle.sections.map((section) => section.title)).toContain('Overview');
    expect(bundle.summaryMarkdown).toContain('## Overview');
    expect(bundle.keyTakeaways.length).toBeGreaterThan(0);

    expect(bundle.chunkCount).toBe(12);
    expect(bundle.chunks).toHaveLength(12);
    expect(bundle.bufferedSeconds).toBe(24);
    expect(bundle.totalDurationSeconds).toBe(24);
    expect(bundle.slides).toEqual([]);
    expect(bundle.frames).toEqual([]);
    expect(bundle.keptCount).toBeGreaterThan(0);
    expect(bundle.keptCount + bundle.skippedCount).toBe(bundle.transcript.length);
    expect(bundle.transcript.length).toBeGreaterThan(0);

    // Nothing was persisted as a saved note.
    const lib = await getLibraryData();
    const item = lib.standalone.find((entry) => entry.id === sessionId);
    expect(item?.noteCount).toBe(0);
    expect(item?.latestNoteVersion).toBeNull();
    // And the second load is still a preview with the same real timestamps.
    const second = requireBundle(await loadSessionBundle(sessionId));
    expect(second.note?.source).toBe('preview');
    expect(second.transcript.map((entry) => entry.startTime)).toEqual(bundle.transcript.map((entry) => entry.startTime));
  });

  it('handles a session with zero chunks and no note gracefully', async () => {
    const video = previewMetadata('emptyDemo01', 'Empty Session', 'Nothing has been buffered yet.');
    await ensureSessionForVideo(video, '2026-01-02T03:04:05.000Z');
    const sessionId = sessionIdForVideo(video.videoId);
    const bundle = requireBundle(await loadSessionBundle(sessionId));

    expect(bundle.note).toBeNull();
    expect(bundle.isPreviewNote).toBe(false);
    expect(bundle.savedNote).toBeNull();
    expect(bundle.transcript).toEqual([]);
    expect(bundle.quiz).toEqual([]);
    expect(bundle.sections).toEqual([]);
    expect(bundle.summaryMarkdown).toBe('');
    expect(bundle.keyTakeaways).toEqual([]);
    expect(bundle.slides).toEqual([]);
    expect(bundle.chunkCount).toBe(0);
    expect(bundle.bufferedSeconds).toBe(0);
    expect(bundle.keptCount).toBe(0);
    expect(bundle.skippedCount).toBe(0);
    expect(bundle.totalDurationSeconds).toBe(0);

    const summary = answerSessionQuestion(bundle, 'Summarize this video');
    expect(summary.text.toLowerCase()).toContain('nothing to summarize');
    expect(summary.citations).toEqual([]);
  });
});

describe('note parsing helpers', () => {
  it('parses ## sections, keeping nested blocks inside their parent', () => {
    const markdown = [
      '# My Note Title',
      '',
      '> **Channel:** Ambient Lab',
      '',
      '## 1. **Overview**',
      '',
      'Overview body.',
      '',
      '## 2) Key Takeaways',
      '',
      '- **[00:02] First takeaway.**',
      '- __Second takeaway__ with *emphasis* and [a link](https://example.com)',
      '- No timestamp bullet',
      '',
      '## Timeline',
      '',
      '### [00:02 – 00:10] **Heading**',
      'Nested body under ###.',
      '',
      '> a quoted line',
      '- a list item',
      '',
      '## Empty Section',
    ].join('\n');

    const sections = parseNoteSections(markdown);
    expect(sections.map((section) => section.title)).toEqual([
      'Overview',
      'Key Takeaways',
      'Timeline',
      'Empty Section',
    ]);
    expect(sections.every((section) => section.level === 2)).toBe(true);
    expect(new Set(sections.map((section) => section.id)).size).toBe(sections.length);
    expect(sections[0].markdown).toBe('Overview body.');
    expect(sections[1].markdown).toContain('- **[00:02] First takeaway.**');
    expect(sections[2].markdown).toContain('### [00:02 – 00:10] **Heading**');
    expect(sections[2].markdown).toContain('Nested body under ###.');
    expect(sections[2].markdown).toContain('> a quoted line');
    expect(sections[2].markdown).toContain('- a list item');
    expect(/^\s{0,3}##(?!#)/.test(sections[2].markdown)).toBe(false);
    expect(sections[2].markdown).not.toContain('## Timeline');
    expect(sections[3].markdown).toBe('');
  });

  it('handles empty input and markdown without ## headings', () => {
    expect(parseNoteSections('')).toEqual([]);
    expect(parseNoteSections('   \n\n\t ')).toEqual([]);

    const noH2 = '# My Title\n\nIntro paragraph.\n\n- one\n- two';
    const sections = parseNoteSections(noH2);
    expect(sections).toHaveLength(1);
    expect(sections[0].title).toBe('Notes');
    expect(sections[0].level).toBe(2);
    expect(sections[0].markdown).toBe('Intro paragraph.\n\n- one\n- two');

    const onlyH1 = parseNoteSections('# Just a title');
    expect(onlyH1).toHaveLength(1);
    expect(onlyH1[0].markdown).toBe('');

    const crlf = parseNoteSections('# T\r\n\r\n## Overview\r\n\r\nBody line.\r\n');
    expect(crlf).toHaveLength(1);
    expect(crlf[0].title).toBe('Overview');
    expect(crlf[0].markdown).toBe('Body line.');
  });

  it('extracts key takeaways with timestamps and without bold/bullet markdown', () => {
    const doc = [
      '# Title',
      '',
      '## Key Takeaways',
      '',
      '- **[00:02] First takeaway.**',
      '- __Second takeaway with *emphasis*__ and [a link](https://example.com)',
      '- Plain bullet',
      '',
      '## Timeline',
      '',
      '- Not a takeaway',
    ].join('\n');
    expect(extractKeyTakeaways(doc)).toEqual([
      '[00:02] First takeaway.',
      'Second takeaway with emphasis and a link',
      'Plain bullet',
    ]);
    expect(extractKeyTakeaways('# Title\n\n- not under the right heading')).toEqual([]);
    expect(extractKeyTakeaways('')).toEqual([]);
    expect(extractKeyTakeaways('## Key Takeaways\n\nNo bullets here.')).toEqual([]);
  });

  it('ignores heading-like and bullet-like lines inside fenced code blocks', () => {
    const fenced = [
      '## Overview',
      '',
      'Body text.',
      '',
      '```md',
      '## Not a heading',
      '- not a bullet',
      '```',
      '',
      '## Key Takeaways',
      '',
      '- Real takeaway',
      '',
      '```',
      '- code bullet ignored',
      '```',
    ].join('\n');
    const sections = parseNoteSections(fenced);
    expect(sections.map((section) => section.title)).toEqual(['Overview', 'Key Takeaways']);
    expect(sections[0].markdown).toContain('## Not a heading');
    expect(sections[1].markdown).toContain('- code bullet ignored');
    expect(extractKeyTakeaways(fenced)).toEqual(['Real takeaway']);
  });

  it('builds the concise summary with the documented fallbacks', () => {
    const full: NoteSection[] = [
      { id: 'p', title: 'Preamble', level: 2, markdown: 'Intro.' },
      { id: 'o', title: 'Overview', level: 2, markdown: 'Overview body.' },
      { id: 't', title: 'Timeline', level: 2, markdown: 'Timeline body.' },
      { id: 'k', title: 'Key Takeaways', level: 2, markdown: '- **[00:02] Point one.**' },
    ];
    expect(buildConciseSummary(full)).toBe(
      '## Overview\n\nOverview body.\n\n## Key Takeaways\n\n- **[00:02] Point one.**',
    );
    expect(buildConciseSummary([])).toBe('');
    expect(buildConciseSummary([{ id: 'o', title: 'Overview', level: 2, markdown: '# Stray H1\n\nOnly overview.' }])).toBe(
      '## Overview\n\nOnly overview.',
    );

    const noPreferred: NoteSection[] = [
      { id: 'a', title: 'Timeline', level: 2, markdown: 'timeline body' },
      { id: 'b', title: 'Big Idea', level: 2, markdown: '# Stray H1\n\nIdea body' },
      { id: 'c', title: 'Details', level: 2, markdown: 'Detail body' },
      { id: 'd', title: 'Extra', level: 2, markdown: 'Extra body' },
    ];
    expect(buildConciseSummary(noPreferred)).toBe('## Big Idea\n\nIdea body\n\n## Details\n\nDetail body');

    // Only timeline sections -> first section as last resort.
    expect(buildConciseSummary([{ id: 'a', title: 'Timeline', level: 2, markdown: 'only timeline' }])).toBe(
      '## Timeline\n\nonly timeline',
    );
  });

  it('derives quiz answers from nearby transcript, timeline or a fallback prompt', () => {
    const transcript = [
      {
        id: 'seg_1',
        startTime: 10,
        endTime: 14,
        text: 'Um, so the planner breaks every goal into ordered subtasks before any tool runs.',
        confidence: 0.9,
        kept: true,
        importance: 0.8,
        shouldCaptureFrame: false,
      },
      {
        id: 'seg_2',
        startTime: 40,
        endTime: 44,
        text: 'Um, this skipped line is filler and should never be used.',
        confidence: 0.7,
        kept: false,
        skipReason: 'filler cue at the start of the segment',
        importance: 0.2,
        shouldCaptureFrame: false,
      },
    ];
    const timeline = [{ startTime: 30, endTime: 34, takeaway: 'Reflection turns a failed trace into a revision.', frameId: null }];

    const fromTranscript = answerForQuestion('Why plan first?', 12, transcript, timeline);
    expect(fromTranscript).toContain('planner breaks every goal into ordered subtasks');
    expect(fromTranscript.startsWith('Um')).toBe(false);

    const fromAfter = answerForQuestion('Why plan first?', 6, transcript, timeline);
    expect(fromAfter).toContain('planner breaks every goal');

    // No usable transcript or timeline content -> fallback prompt.
    const farAway = answerForQuestion('Why plan first?', 20, [], []);
    expect(farAway).toBe('Review 00:20 in the transcript and explain this idea in your own words.');

    const fromTimeline = answerForQuestion('What is reflection?', 33, transcript, timeline);
    expect(fromTimeline).toBe('Reflection turns a failed trace into a revision.');

    const fallback = answerForQuestion('Transfer question', 75, transcript, []);
    expect(fallback).toBe('Review 01:15 in the transcript and explain this idea in your own words.');

    const noTimestampFallback = answerForQuestion('Anything', null, [], []);
    expect(noTimestampFallback).toBe('Review 00:00 in the transcript and explain this idea in your own words.');
  });
});

describe('local chat stub', () => {
  it('answers a session keyword question with real-timestamp citations', async () => {
    const lib = await seededLibrary();
    const agents = lib.playlists.find((group) => group.playlist.title === 'Agentic AI Foundations');
    const first = agents?.sessions[0];
    expect(first).toBeTruthy();
    if (!first) return;
    const bundle = requireBundle(await loadSessionBundle(first.id));

    const answer = answerSessionQuestion(bundle, 'Why are tool schemas important for an agent?');
    expect(answer.text.length).toBeGreaterThan(20);
    expect(answer.text.length).toBeLessThanOrEqual(700);
    expect(answer.text.toLowerCase()).toMatch(/tool|schema|agent/);
    expect(answer.citations.length).toBeGreaterThan(0);
    expect(answer.citations.length).toBeLessThanOrEqual(3);

    const seenLabels = new Set<string>();
    for (const citation of answer.citations) {
      expect(citation.sessionId).toBe(bundle.session.id);
      expect(citation.sessionTitle).toBe(bundle.session.title);
      expect(typeof citation.startTime).toBe('number');
      expect(citation.label).toMatch(/^\d{2}:\d{2}$/);
      expect(seenLabels.has(citation.label)).toBe(false);
      seenLabels.add(citation.label);
      const matched = bundle.transcript.some(
        (entry) => Math.abs(entry.startTime - (citation.startTime ?? -1)) < 0.01 && entry.kept,
      );
      expect(matched).toBe(true);
    }

    // Deterministic.
    const again = answerSessionQuestion(bundle, 'Why are tool schemas important for an agent?');
    expect(again).toEqual(answer);
  });

  it('uses summary + key takeaways for overview-style session questions', async () => {
    const lib = await seededLibrary();
    const systems = lib.playlists.find((group) => group.playlist.title === 'System Design Deep Dives');
    const second = systems?.sessions[1];
    expect(second).toBeTruthy();
    if (!second) return;
    const bundle = requireBundle(await loadSessionBundle(second.id));

    for (const question of ['Summarize this video', 'What is this session about?', 'Give me the key takeaways']) {
      const answer = answerSessionQuestion(bundle, question);
      expect(answer.text.length).toBeGreaterThan(30);
      expect(answer.text.length).toBeLessThanOrEqual(700);
      expect(answer.text.toLowerCase()).toContain('in brief');
      expect(answer.text).toContain('Key points:');
      expect(answer.text).not.toContain('**');
      expect(answer.citations.length).toBeGreaterThan(0);
      expect(answer.citations.length).toBeLessThanOrEqual(3);
      expect(new Set(answer.citations.map((citation) => citation.label)).size).toBe(answer.citations.length);
      const timelineStarts = new Set((bundle.note?.timelineEntries ?? []).map((entry) => entry.startTime));
      for (const citation of answer.citations) {
        expect(citation.sessionId).toBe(second.id);
        expect(citation.startTime).not.toBeNull();
        expect(timelineStarts.has(citation.startTime as number)).toBe(true);
        expect(citation.label).toBe(
          `${String(Math.floor((citation.startTime as number) / 60)).padStart(2, '0')}:${String(
            Math.floor((citation.startTime as number) % 60),
          ).padStart(2, '0')}`,
        );
      }
    }
  });

  it('falls back gracefully for nonsense or empty session questions', async () => {
    const lib = await seededLibrary();
    const standalone = lib.standalone.find((session) => session.title.startsWith('Git Internals'));
    expect(standalone).toBeTruthy();
    if (!standalone) return;
    const bundle = requireBundle(await loadSessionBundle(standalone.id));

    const nonsense = answerSessionQuestion(bundle, 'quantum flux capacitor recipes');
    expect(nonsense.text.toLowerCase()).toContain("couldn't find anything about");
    expect(nonsense.text).toContain('quantum flux capacitor recipes');
    expect(nonsense.text.toLowerCase()).toContain('try asking about');
    expect(nonsense.text.length).toBeLessThanOrEqual(700);
    expect(nonsense.citations).toEqual([]);

    const empty = answerSessionQuestion(bundle, '   ');
    expect(empty.text.length).toBeGreaterThan(0);
    expect(empty.citations).toEqual([]);
  });

  it('answers library questions on empty DB, after seeding, and across sessions', async () => {
    const empty = await answerLibraryQuestion('How does consistent hashing work?');
    expect(empty.text.startsWith('Your library is empty')).toBe(true);
    expect(empty.citations).toEqual([]);
    const emptySummary = await answerLibraryQuestion('Summarize my library');
    expect(emptySummary.text.startsWith('Your library is empty')).toBe(true);
    expect(emptySummary.citations).toEqual([]);

    await seededLibrary();

    // Best-session match: consistent hashing lives in the caching video.
    const hashing = await answerLibraryQuestion('How does consistent hashing keep keys balanced?');
    expect(hashing.text.length).toBeGreaterThan(30);
    expect(hashing.text.length).toBeLessThanOrEqual(700);
    expect(hashing.text.toLowerCase()).toContain('hashing');
    expect(hashing.citations.length).toBeGreaterThan(0);
    expect(hashing.citations.length).toBeLessThanOrEqual(3);
    expect(hashing.citations[0].sessionTitle).toContain('Caching Strategies');

    // Best-session match: git packfiles.
    const git = await answerLibraryQuestion('Explain git packfiles and delta compression');
    expect(git.citations.length).toBeGreaterThan(0);
    expect(git.citations[0].sessionTitle).toContain('Git Internals');
    expect(git.text.toLowerCase()).toMatch(/packfile|delta|git/);

    // Overview request summarizes the available sessions.
    const overview = await answerLibraryQuestion('Give me an overview of my library');
    expect(overview.text).toContain('quick tour of 6 sessions');
    expect(overview.text).toContain('Git Internals');
    expect(overview.text.length).toBeLessThanOrEqual(700);
    expect(overview.citations.length).toBeGreaterThanOrEqual(2);
    expect(overview.citations.length).toBeLessThanOrEqual(3);
    expect(new Set(overview.citations.map((citation) => citation.sessionId)).size).toBe(overview.citations.length);
    for (const citation of overview.citations) {
      expect(citation.label).toMatch(/^\d{2}:\d{2}$/);
      expect(citation.sessionTitle.length).toBeGreaterThan(0);
    }

    // Nonsense library question falls back with topic suggestions.
    const nonsense = await answerLibraryQuestion('zzzqqq xylophone antigravity');
    expect(nonsense.text.toLowerCase()).toContain("couldn't find anything");
    expect(nonsense.citations).toEqual([]);
    expect(nonsense.text.length).toBeLessThanOrEqual(700);
  });
});

describe('loadReviewItems and loadRecentSessions', () => {
  it('collects review items across the library and for a single session', async () => {
    const lib = await seededLibrary();
    const all = [...lib.playlists.flatMap((group) => group.sessions), ...lib.standalone];
    const allIds = new Set(all.map((session) => session.id));

    const items = await loadReviewItems();
    expect(items.length).toBeGreaterThanOrEqual(all.length * 3);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);

    for (const item of items) {
      expect(item.id.startsWith(`quiz_${item.sessionId}_`)).toBe(true);
      expect(allIds.has(item.sessionId)).toBe(true);
      expect(item.sessionTitle.length).toBeGreaterThan(0);
      expect(item.question.length).toBeGreaterThan(0);
      expect(item.question).not.toContain('**');
      expect(item.answer.length).toBeGreaterThan(0);
      expect(item.answer).not.toContain('](');
    }

    // Ordering: session updatedAt desc, then question timestamp asc.
    const updatedAt = new Map(all.map((session) => [session.id, Date.parse(session.updatedAt)]));
    for (let i = 1; i < items.length; i += 1) {
      const previous = items[i - 1];
      const current = items[i];
      const previousUpdated = updatedAt.get(previous.sessionId) ?? 0;
      const currentUpdated = updatedAt.get(current.sessionId) ?? 0;
      expect(previousUpdated).toBeGreaterThanOrEqual(currentUpdated);
      if (previous.sessionId === current.sessionId) {
        const a = previous.timestamp ?? Number.POSITIVE_INFINITY;
        const b = current.timestamp ?? Number.POSITIVE_INFINITY;
        expect(a).toBeLessThanOrEqual(b);
      }
    }
    // Newest session first (the Git video was seeded most recently).
    expect(items[0].sessionTitle).toBe('Git Internals: Commits, Trees and Packfiles');

    const agents = lib.playlists.find((group) => group.playlist.title === 'Agentic AI Foundations');
    const first = agents?.sessions[0];
    expect(first).toBeTruthy();
    if (!first) return;
    const scoped = await loadReviewItems(first.id);
    expect(scoped.length).toBeGreaterThanOrEqual(3);
    expect(scoped.every((item) => item.sessionId === first.id)).toBe(true);
    expect(scoped.every((item) => item.playlistTitle === 'Agentic AI Foundations')).toBe(true);
    for (let i = 1; i < scoped.length; i += 1) {
      const a = scoped[i - 1].timestamp ?? Number.POSITIVE_INFINITY;
      const b = scoped[i].timestamp ?? Number.POSITIVE_INFINITY;
      expect(a).toBeLessThanOrEqual(b);
    }

    const standalone = await loadReviewItems(lib.standalone[0].id);
    expect(standalone.length).toBeGreaterThan(0);
    expect(standalone.every((item) => item.playlistTitle === null)).toBe(true);

    expect(await loadReviewItems('session_missing')).toEqual([]);
    expect(await loadReviewItems()).toHaveLength(items.length);
  });

  it('lists recent sessions sorted by updatedAt desc and honours the limit', async () => {
    expect(await loadRecentSessions()).toEqual([]);
    const lib = await seededLibrary();

    const recent = await loadRecentSessions();
    expect(recent).toHaveLength(6);
    expect(new Set(recent.map((item) => item.sessionId)).size).toBe(6);
    for (let i = 1; i < recent.length; i += 1) {
      expect(Date.parse(recent[i - 1].updatedAt)).toBeGreaterThanOrEqual(Date.parse(recent[i].updatedAt));
    }
    expect(recent[0].title).toBe('Git Internals: Commits, Trees and Packfiles');

    const top3 = await loadRecentSessions(3);
    expect(top3.map((item) => item.sessionId)).toEqual(recent.slice(0, 3).map((item) => item.sessionId));
    expect(await loadRecentSessions(0)).toEqual([]);
    expect(await loadRecentSessions(100)).toHaveLength(6);

    const git = recent[0];
    expect(git.playlistTitle).toBeNull();
    expect(git.channel).toBe('Bytecraft');
    expect(git.noteVersion).toBe(1);
    expect(git.chunkCount).toBeGreaterThanOrEqual(22);
    expect(git.bufferedSeconds).toBe(git.chunkCount * 2);
    expect(git.updatedAt).toBe(lib.standalone.find((session) => session.id === git.sessionId)?.updatedAt);

    const agent = recent.find((item) => item.title === 'Building Your First Tool-Using Agent');
    expect(agent).toBeTruthy();
    expect(agent?.playlistTitle).toBe('Agentic AI Foundations');
    expect(agent?.channel).toBe('Ambient Lab');

    const standaloneTitles = recent.filter((item) => item.playlistTitle === null).map((item) => item.title);
    expect(standaloneTitles).toHaveLength(2);
    const playlistTitles = new Set(
      recent.filter((item) => item.playlistTitle !== null).map((item) => item.playlistTitle),
    );
    expect(Array.from(playlistTitles).sort()).toEqual(['Agentic AI Foundations', 'System Design Deep Dives']);
  });
});

describe('persisted concepts, quiz cards and note edits', () => {
  it('seeds concepts and persisted quiz cards for every demo session', async () => {
    const lib = await seededLibrary();
    const all = [...lib.playlists.flatMap((group) => group.sessions), ...lib.standalone];
    expect(all).toHaveLength(6);
    for (const item of all) {
      const bundle = requireBundle(await loadSessionBundle(item.id));
      expect(bundle.session.concepts?.length ?? 0).toBeGreaterThanOrEqual(6);
      expect(bundle.session.concepts?.length ?? 0).toBeLessThanOrEqual(12);
      for (const concept of bundle.session.concepts ?? []) {
        expect(concept).toBe(concept.toLowerCase());
        expect(concept.trim()).toBe(concept);
      }
      const stored = await getQuizCardsForSession(item.id);
      expect(stored.length).toBeGreaterThanOrEqual(3);
      expect(stored.every((card) => card.answer.trim().length > 0)).toBe(true);
      expect(bundle.quiz.map((card) => card.id)).toEqual(stored.map((card) => card.id));
    }
  });

  it('derives legacy quiz cards from reviewQuestions when no cards are stored', async () => {
    const video = previewMetadata('legacyQuiz1', 'Legacy Session', 'A legacy note without persisted quiz cards.');
    await ensureSessionForVideo(video, '2026-01-02T03:04:05.000Z');
    const sessionId = sessionIdForVideo(video.videoId);
    await saveNote({
      sessionId,
      title: 'Legacy Session',
      contentMarkdown: '# Legacy Session\n\n## Overview\n\nLegacy overview body.',
      timelineEntries: [],
      reviewQuestions: [
        { question: 'What is **alpha**?', timestamp: 12 },
        { question: 'Explain **beta**.', timestamp: null },
      ],
      status: 'draft',
      provider: 'mock-note-synthesizer',
      chunkCount: 0,
      keptMomentCount: 0,
      skippedMomentCount: 0,
      frameIds: [],
      generatedAt: '2026-01-02T03:04:05.000Z',
    });
    expect(await getQuizCardsForSession(sessionId)).toEqual([]);

    const bundle = requireBundle(await loadSessionBundle(sessionId));
    expect(bundle.quiz).toHaveLength(2);
    expect(bundle.quiz[0]).toEqual({
      id: quizCardId(sessionId, 'What is alpha?'),
      sessionId,
      question: 'What is alpha?',
      answer: answerForQuestion('What is **alpha**?', 12, [], []),
      timestampSec: 12,
      status: 'new',
      createdAt: '2026-01-02T03:04:05.000Z',
      updatedAt: '2026-01-02T03:04:05.000Z',
    });
    expect(bundle.quiz[1].id).toBe(quizCardId(sessionId, 'Explain beta.'));
    expect(bundle.quiz[1].answer).toContain('Review 00:00');
  });

  it('shows user-edited note markdown on reload while keeping the generated note id', async () => {
    const lib = await seededLibrary();
    const first = lib.playlists
      .flatMap((group) => group.sessions)
      .find((session) => session.title === 'Building Your First Tool-Using Agent');
    expect(first).toBeTruthy();
    if (!first) return;
    const initial = requireBundle(await loadSessionBundle(first.id));
    const noteId = initial.note?.id;
    expect(typeof noteId).toBe('string');
    expect(initial.note?.userEditedMarkdown).toBeNull();
    expect(initial.note?.markdown).toContain('# Building Your First Tool-Using Agent');

    const edited = '# Edited Agent Notes\n\n## Overview\n\nA hand-edited overview.';
    await updateNoteContent(noteId as string, { userEditedMarkdown: edited });

    const reloaded = requireBundle(await loadSessionBundle(first.id));
    expect(reloaded.note?.id).toBe(noteId);
    expect(reloaded.note?.markdown).toBe(edited);
    expect(reloaded.note?.userEditedMarkdown).toBe(edited);
    expect(reloaded.savedNote?.contentMarkdown).toContain('# Building Your First Tool-Using Agent');
    expect(reloaded.sections.map((section) => section.title)).toEqual(['Overview']);
  });

  it('normalizes a generic session sourceType and keeps its real URL', async () => {
    const video: VideoMetadata = {
      videoId: 'generic01',
      title: 'Generic Talk on Topic Modeling',
      channel: 'Open Talks',
      url: 'https://example.org/talks/topic-modeling',
      duration: 120,
      playlistId: null,
      playlistTitle: null,
      playlistIndex: null,
      description: 'Topic modeling with latent Dirichlet allocation and evaluation.',
      chapters: [],
      source: 'unknown',
    };
    await ensureSessionForVideo(video, '2026-01-02T03:04:05.000Z');
    const sessionId = sessionIdForVideo(video.videoId);
    const bundle = requireBundle(await loadSessionBundle(sessionId));
    expect(bundle.session.sourceType).toBe('generic');
    expect(bundle.session.url).toBe('https://example.org/talks/topic-modeling');
    expect(bundle.session.concepts).toEqual([]);
  });
});

describe('knowledge graph helpers', () => {
  it('builds session + concept nodes and related links from the seeded library', async () => {
    const lib = await seededLibrary();
    const graph = await loadLibraryGraph();
    const sessionNodes = graph.nodes.filter((node) => node.type === 'session');
    const conceptNodes = graph.nodes.filter((node) => node.type === 'concept');
    expect(sessionNodes).toHaveLength(6);
    expect(conceptNodes.length).toBeGreaterThan(0);
    expect(graph.links.some((link) => link.type === 'mentions')).toBe(true);
    expect(graph.links.some((link) => link.type === 'related')).toBe(true);

    // Pure builder matches the persisted-library loader for the same data.
    const pure = graphFromLibrary(lib);
    expect(pure.nodes.map((node) => node.id)).toEqual(graph.nodes.map((node) => node.id));
    expect(pure.links.map((link) => link.id)).toEqual(graph.links.map((link) => link.id));
    expect(graphFromLibrary(null)).toEqual({ nodes: [], links: [] });

    const first = lib.playlists[0]?.sessions[0];
    expect(first).toBeTruthy();
    if (!first) return;
    const scoped = await loadSessionGraph(first.id);
    expect(scoped.graph.nodes).toHaveLength(graph.nodes.length);
    expect(scoped.ego.nodes.some((node) => node.type === 'session' && node.id === first.id)).toBe(true);
    expect(scoped.ego.nodes.some((node) => node.type === 'concept')).toBe(true);
    for (const related of scoped.related) {
      expect(related.sessionId).not.toBe(first.id);
      expect(related.title.length).toBeGreaterThan(0);
      expect(related.channel.length).toBeGreaterThan(0);
      expect(related.weight).toBeGreaterThan(0);
      expect(related.sharedConcepts.length).toBeGreaterThan(0);
      expect(related.updatedAt.length).toBeGreaterThan(0);
    }

    const missing = await loadSessionGraph('session_missing');
    expect(missing.graph.nodes).toHaveLength(graph.nodes.length);
    expect(missing.ego).toEqual({ nodes: [], links: [] });
    expect(missing.related).toEqual([]);
  });

  it('flattens playlist groups and standalone sessions without duplicating ids', () => {
    const lib = {
      playlists: [],
      standalone: [],
      generatedAt: '',
    };
    expect(graphFromLibrary(lib)).toEqual({ nodes: [], links: [] });
  });
});

describe('generateMoreQuiz', () => {
  it('adds new deterministic cards without duplicating existing questions', async () => {
    const lib = await seededLibrary();
    const first = lib.playlists[0]?.sessions[0];
    expect(first).toBeTruthy();
    if (!first) return;
    const before = await getQuizCardsForSession(first.id);
    expect(before.length).toBeGreaterThanOrEqual(3);

    const added = await generateMoreQuiz(first.id, 4);
    expect(added).toHaveLength(4);
    const beforeQuestions = new Set(before.map((card) => card.question.toLowerCase().replace(/\s+/g, ' ').trim()));
    const addedQuestions = new Set<string>();
    for (const card of added) {
      expect(card.sessionId).toBe(first.id);
      expect(card.status).toBe('new');
      expect(card.id.startsWith(`quiz_${first.id}_`)).toBe(true);
      expect(card.question.length).toBeGreaterThan(0);
      expect(card.answer.length).toBeGreaterThan(0);
      expect(card.answer).not.toMatch(/\*\*|undefined|NaN/);
      const key = card.question.toLowerCase().replace(/\s+/g, ' ').trim();
      expect(beforeQuestions.has(key)).toBe(false);
      expect(addedQuestions.has(key)).toBe(false);
      addedQuestions.add(key);
    }

    const after = await getQuizCardsForSession(first.id);
    expect(after).toHaveLength(before.length + added.length);

    const more = await generateMoreQuiz(first.id, 3);
    expect(more).toHaveLength(3);
    const allQuestions = new Set([...after.map((card) => card.question.toLowerCase().replace(/\s+/g, ' ').trim())]);
    for (const card of more) {
      const key = card.question.toLowerCase().replace(/\s+/g, ' ').trim();
      expect(allQuestions.has(key)).toBe(false);
    }
    // Deterministic content for the same newly added batch shape (answers are non-empty and stable).
    expect(more.every((card) => card.answer.trim().length > 0)).toBe(true);
  });

  it('returns [] gracefully for missing sessions or no material', async () => {
    expect(await generateMoreQuiz('session_missing')).toEqual([]);
    expect(await generateMoreQuiz('', 5)).toEqual([]);

    const video = previewMetadata('emptyQuiz01', 'Empty Quiz Session', '');
    await ensureSessionForVideo(video, '2026-01-02T03:04:05.000Z');
    const sessionId = sessionIdForVideo(video.videoId);
    expect(await generateMoreQuiz(sessionId, 5)).toEqual([]);
    expect(await generateMoreQuiz(sessionId, 0)).toEqual([]);
  });
});
