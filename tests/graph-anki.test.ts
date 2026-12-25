import { describe, expect, it } from 'vitest';
import {
  buildEgoGraph,
  buildLibraryGraph,
  colorForPlaylist,
  deriveConceptsFromMarkdown,
  GRAPH_NEUTRAL_COLOR,
  graphPlaylistColors,
  normalizeConcept,
  normalizeConcepts,
  parseConceptInput,
  relatedSessions,
  type GraphSessionInput,
} from '../src/shared/graph';
import { ankiFilename, buildAnkiTsv, sanitizeAnkiTag, sanitizeTsvField } from '../src/shared/anki';

const playlists = [
  { id: 'PL_beta', title: 'Kernel Notes' },
  { id: 'PL_alpha', title: 'System Design' },
];

const sessions: GraphSessionInput[] = [
  { id: 'session_s1', title: 'Caching Strategies', channel: 'Kernel Notes', playlistId: 'PL_alpha', concepts: ['Caching', 'Redis', 'consistent hashing'], noteCount: 1 },
  { id: 'session_s2', title: 'Message Queues', channel: 'Kernel Notes', playlistId: 'PL_alpha', concepts: ['caching', 'Kafka', 'backpressure'], noteCount: 1 },
  { id: 'session_s3', title: 'Git Internals', channel: 'Bytecraft', playlistId: null, concepts: ['Git', 'packfiles'], noteCount: 1 },
  { id: 'session_s4', title: 'Attention Mechanism', channel: 'Gradient Studio', playlistId: 'PL_beta', concepts: [], noteCount: 0 },
];

describe('concept normalization', () => {
  it('normalizes single concepts and rejects empty/too short/too long values', () => {
    expect(normalizeConcept('  #Caching   Strategies! ')).toBe('caching strategies');
    expect(normalizeConcept('`Redis`')).toBe('redis');
    expect(normalizeConcept('a')).toBeNull();
    expect(normalizeConcept('   ')).toBeNull();
    expect(normalizeConcept('x'.repeat(60))).toBeNull();
    expect(normalizeConcept(42)).toBeNull();
    expect(normalizeConcept(null)).toBeNull();
  });

  it('dedupes preserving order and caps the list', () => {
    expect(normalizeConcepts(['Redis', 'redis', 'GIT', '  caching ', 42, ''])).toEqual(['redis', 'git', 'caching']);
    expect(normalizeConcepts(['a1', 'b2', 'c3', 'd4'], 2)).toEqual(['a1', 'b2']);
    expect(normalizeConcepts('redis')).toEqual([]);
    expect(normalizeConcepts(undefined)).toEqual([]);
  });

  it('parses comma/newline/semicolon separated user input', () => {
    expect(parseConceptInput('Consistent Hashing, #caching\nRedis; redis')).toEqual([
      'consistent hashing',
      'caching',
      'redis',
    ]);
  });

  it('derives fallback concepts from markdown headings and concept lines', () => {
    const md = [
      '# Caching Strategies',
      '',
      '## Overview',
      'Intro text.',
      '## Consistent Hashing',
      'Ring details.',
      '## Redis Eviction Policies!',
      'More.',
      '## Review Questions',
      '1. What?',
      'Key concepts: LRU, TTL cache',
    ].join('\n');
    expect(deriveConceptsFromMarkdown(md)).toEqual([
      'consistent hashing',
      'redis eviction policies',
      'lru',
      'ttl cache',
    ]);
    expect(deriveConceptsFromMarkdown('')).toEqual([]);
  });
});

describe('buildLibraryGraph', () => {
  it('builds session + concept nodes, mentions and weighted related links deterministically', () => {
    const graph = buildLibraryGraph({ sessions: [...sessions].reverse(), playlists });
    const sessionNodes = graph.nodes.filter((node) => node.type === 'session');
    const conceptNodes = graph.nodes.filter((node) => node.type === 'concept');

    expect(sessionNodes.map((node) => node.id)).toEqual(['session_s1', 'session_s2', 'session_s3', 'session_s4']);
    expect(conceptNodes.map((node) => node.concept)).toEqual([
      'backpressure',
      'caching',
      'consistent hashing',
      'git',
      'kafka',
      'packfiles',
      'redis',
    ]);

    const caching = conceptNodes.find((node) => node.concept === 'caching');
    expect(caching?.weight).toBe(2);
    expect(caching?.id).toBe('concept:caching');
    expect(conceptNodes.find((node) => node.concept === 'redis')?.weight).toBe(1);

    const mentions = graph.links.filter((link) => link.type === 'mentions');
    expect(mentions).toHaveLength(8);
    expect(mentions).toContainEqual({
      id: 'mentions:session_s1:caching',
      source: 'session_s1',
      target: 'concept:caching',
      type: 'mentions',
      weight: 1,
    });

    const related = graph.links.filter((link) => link.type === 'related');
    expect(related).toEqual([
      { id: 'related:session_s1:session_s2', source: 'session_s1', target: 'session_s2', type: 'related', weight: 1 },
    ]);
    // Session nodes carry playlist grouping + deterministic colors.
    expect(sessionNodes.find((n) => n.id === 'session_s1')?.playlistTitle).toBe('System Design');
    expect(sessionNodes.find((n) => n.id === 'session_s1')?.color).toBe(colorForPlaylist('PL_alpha', graphPlaylistColors(playlists)));
    expect(sessionNodes.find((n) => n.id === 'session_s3')?.color).toBe(GRAPH_NEUTRAL_COLOR);
    expect(sessionNodes.find((n) => n.id === 'session_s3')?.playlistTitle).toBeNull();
    // Deterministic across input order.
    expect(buildLibraryGraph({ sessions, playlists })).toEqual(graph);
  });

  it('weights related links by shared concept count and ignores sessions without concepts', () => {
    const graph = buildLibraryGraph({
      sessions: [
        { id: 's_a', title: 'A', concepts: ['one', 'two', 'three'] },
        { id: 's_b', title: 'B', concepts: ['one', 'two', 'four'] },
        { id: 's_c', title: 'C', concepts: ['three'] },
        { id: 's_d', title: 'D' },
      ],
    });
    const related = graph.links.filter((link) => link.type === 'related');
    expect(related.map((link) => [link.source, link.target, link.weight])).toEqual([
      ['s_a', 's_b', 2],
      ['s_a', 's_c', 1],
    ]);
    const concept = graph.nodes.find((node) => node.concept === 'three');
    expect(concept?.weight).toBe(2);
  });

  it('handles empty or malformed input', () => {
    expect(buildLibraryGraph({ sessions: [] })).toEqual({ nodes: [], links: [] });
    expect(buildLibraryGraph({} as never)).toEqual({ nodes: [], links: [] });
    const deduped = buildLibraryGraph({ sessions: [{ id: 'x', concepts: ['A'] }, { id: 'x', concepts: ['B'] }] });
    expect(deduped.nodes.filter((node) => node.type === 'session')).toHaveLength(1);
  });

  it('assigns playlist colors by sorted playlist id, independent of input order', () => {
    const colorsA = graphPlaylistColors(playlists);
    const colorsB = graphPlaylistColors([...playlists].reverse());
    expect([...colorsA.entries()]).toEqual([...colorsB.entries()]);
    expect(colorsA.get('PL_alpha')).not.toBe(colorsA.get('PL_beta'));
    expect(colorForPlaylist('missing', colorsA)).toBe(GRAPH_NEUTRAL_COLOR);
    expect(colorForPlaylist(null, colorsA)).toBe(GRAPH_NEUTRAL_COLOR);
  });
});

describe('relatedSessions & buildEgoGraph', () => {
  const graph = buildLibraryGraph({ sessions, playlists });

  it('ranks related sessions by shared concept weight with shared concept names', () => {
    expect(relatedSessions(graph, 'session_s1')).toEqual([
      { sessionId: 'session_s2', weight: 1, sharedConcepts: ['caching'] },
    ]);
    expect(relatedSessions(graph, 'session_s3')).toEqual([]);
    expect(relatedSessions(graph, 'missing')).toEqual([]);
  });

  it('builds a compact ego graph around one session', () => {
    const ego = buildEgoGraph(graph, 'session_s1');
    const nodeIds = ego.nodes.map((node) => node.id);
    expect(nodeIds).toContain('session_s1');
    expect(nodeIds).toContain('session_s2');
    expect(nodeIds).toContain('concept:caching');
    expect(nodeIds).toContain('concept:redis');
    expect(nodeIds).toContain('concept:consistent hashing');
    // Up to two concepts from the related session give context.
    const relatedExtras = nodeIds.filter((id) => id === 'concept:kafka' || id === 'concept:backpressure');
    expect(relatedExtras.length).toBeLessThanOrEqual(2);
    expect(nodeIds).not.toContain('session_s3');
    for (const link of ego.links) {
      expect(nodeIds).toContain(link.source);
      expect(nodeIds).toContain(link.target);
    }
    expect(ego.links.some((link) => link.id === 'related:session_s1:session_s2')).toBe(true);
    expect(ego.links.some((link) => link.id === 'mentions:session_s3:git')).toBe(false);
  });

  it('returns an empty graph for unknown sessions and respects maxRelated', () => {
    expect(buildEgoGraph(graph, 'missing')).toEqual({ nodes: [], links: [] });
    const limited = buildEgoGraph(graph, 'session_s1', { maxRelated: 0 });
    expect(limited.nodes.map((node) => node.id).sort()).toEqual([
      'concept:caching',
      'concept:consistent hashing',
      'concept:redis',
      'session_s1',
    ]);
    expect(limited.links.every((link) => link.type === 'mentions')).toBe(true);
  });
});

describe('Anki TSV export', () => {
  it('sanitizes fields so tabs/newlines never break the three-column grid', () => {
    expect(sanitizeTsvField('  What\tis\nLRU?  ')).toBe('What is LRU?');
    expect(sanitizeTsvField(null)).toBe('');
    expect(sanitizeAnkiTag('Consistent Hashing & Caching!!')).toBe('consistent_hashing_caching');
  });

  it('builds Front\\tBack\\tTags rows with session, concept and status tags', () => {
    const tsv = buildAnkiTsv(
      [
        { question: 'What is LRU?', answer: 'Least recently used\neviction.', status: 'got_it' },
        { question: 'Explain\tconsistent hashing', answer: 'A ring of nodes.', status: 'review' },
        { question: '   ', answer: 'ignored' },
      ],
      { sessionTitle: 'Caching 101', concepts: ['Redis', 'consistent hashing'] },
    );
    const rows = tsv.trimEnd().split('\n');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toBe('What is LRU?\tLeast recently used eviction.\tcaching_101 redis consistent_hashing status_got_it');
    expect(rows[1]).toBe('Explain consistent hashing\tA ring of nodes.\tcaching_101 redis consistent_hashing status_review');
    rows.forEach((row) => expect(row.split('\t')).toHaveLength(3));
    expect(tsv.endsWith('\n')).toBe(true);
  });

  it('returns an empty string when no valid cards exist and derives safe filenames', () => {
    expect(buildAnkiTsv([])).toBe('');
    expect(buildAnkiTsv([{ question: '' }])).toBe('');
    expect(buildAnkiTsv([{ question: 'Q?', answer: 'A.' }])).toBe('Q?\tA.\t\n');
    expect(ankiFilename('Caching 101: LRU → Redis!')).toBe('caching-101-lru-redis-quiz.tsv');
    expect(ankiFilename('')).toBe('ambient-notes-quiz.tsv');
  });
});
