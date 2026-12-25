/**
 * Deterministic local knowledge-graph helpers.
 *
 * Zero API calls: the graph is derived entirely from persisted sessions
 * (title, playlist and extracted `concepts`). The same pure builder powers the
 * full Graph view, the Connections tab ego-graph and session relatedness.
 */

import type { PlaylistRecord, SessionRecord } from './types';

export type GraphNodeType = 'session' | 'concept';
export type GraphLinkType = 'mentions' | 'related';

export interface GraphNode {
  id: string;
  type: GraphNodeType;
  label: string;
  /** Session node: the session id. */
  sessionId?: string;
  /** Concept node: the normalized concept tag. */
  concept?: string;
  /** Session node: playlist grouping. */
  playlistId?: string | null;
  playlistTitle?: string | null;
  /** Deterministic playlist-group colour (hex). */
  color: string;
  /** Session: number of concept mentions; concept: number of sessions mentioning it. */
  weight: number;
  /** Session: channel / site name. */
  subtitle?: string;
}

export interface GraphLink {
  id: string;
  source: string;
  target: string;
  type: GraphLinkType;
  weight: number;
}

export interface LibraryGraph {
  nodes: GraphNode[];
  links: GraphLink[];
}

/** Pastel-adjacent palette for playlist colour grouping (assigned by sorted playlist id). */
export const GRAPH_PALETTE: readonly string[] = [
  '#d95f33',
  '#4f7d5a',
  '#5a6ea8',
  '#b07a2a',
  '#9b5f8a',
  '#3f8a8a',
  '#8a6a4f',
  '#6c7a89',
];

/** Standalone sessions / concepts use a warm neutral. */
export const GRAPH_NEUTRAL_COLOR = '#8a8378';
export const GRAPH_CONCEPT_COLOR = '#6e6b64';

export const MAX_CONCEPTS_PER_SESSION = 24;

const CONCEPT_STOPWORDS: ReadonlySet<string> = new Set([
  'overview',
  'summary',
  'key takeaways',
  'key takeaway',
  'takeaways',
  'review questions',
  'review',
  'notes',
  'transcript',
  'timeline',
  'introduction',
  'conclusion',
  'recap',
  'references',
  'further reading',
  'key concepts',
  'concepts',
  'topics',
  'key terms',
]);

/** Normalizes one concept tag: lowercase, trimmed, punctuation-light, length 2–48. */
export function normalizeConcept(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw
    .toLowerCase()
    .replace(/[#*_`~]/g, ' ')
    .replace(/^[\s\-•–—]+/, '')
    .replace(/[\s\-•–—:;,.!?]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length < 2 || text.length > 48) return null;
  if (!/[a-z0-9\u00c0-\uffff]/.test(text)) return null;
  return text;
}

/** Normalizes and dedupes a list of concepts (stable order, capped). */
export function normalizeConcepts(raw: unknown, limit = MAX_CONCEPTS_PER_SESSION): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const concept = normalizeConcept(item);
    if (!concept || seen.has(concept)) continue;
    seen.add(concept);
    out.push(concept);
    if (out.length >= limit) break;
  }
  return out;
}

/** Parses free-form comma/newline separated user input into normalized concepts. */
export function parseConceptInput(value: string): string[] {
  if (typeof value !== 'string') return [];
  return normalizeConcepts(value.split(/[,\n;]/));
}

/**
 * Lightweight deterministic concept extraction from note markdown. Used only
 * as a fallback when a provider does not return explicit concepts.
 */
export function deriveConceptsFromMarkdown(markdown: string, limit = 10): string[] {
  if (typeof markdown !== 'string' || markdown.trim().length === 0) return [];
  const found: string[] = [];
  const headingPattern = /^#{2,4}\s+(.+?)\s*#*$/gm;
  let match: RegExpExecArray | null;
  while ((match = headingPattern.exec(markdown)) !== null && found.length < limit * 2) {
    const heading = match[1] ?? '';
    const cleaned = heading.replace(/^\d+[.)]\s*/, '').trim();
    if (CONCEPT_STOPWORDS.has(cleaned.toLowerCase())) continue;
    found.push(cleaned);
  }
  const termsLine = /(?:key concepts|key terms|concepts|topics)\s*:\s*(.+)/i.exec(markdown);
  if (termsLine?.[1]) {
    for (const part of termsLine[1].split(/[,;|]/)) found.push(part.trim());
  }
  return normalizeConcepts(found, limit);
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b);
}

/** Assigns a deterministic palette colour to each playlist id (sorted by id). */
export function graphPlaylistColors(
  playlists: ReadonlyArray<Pick<PlaylistRecord, 'id'>> | undefined,
): Map<string, string> {
  const colors = new Map<string, string>();
  const ids = (playlists ?? [])
    .map((playlist) => (typeof playlist?.id === 'string' ? playlist.id : ''))
    .filter((id) => id.length > 0)
    .sort(compareText);
  ids.forEach((id, index) => {
    colors.set(id, GRAPH_PALETTE[index % GRAPH_PALETTE.length] ?? GRAPH_NEUTRAL_COLOR);
  });
  return colors;
}

export function colorForPlaylist(
  playlistId: string | null | undefined,
  colors: ReadonlyMap<string, string>,
): string {
  if (!playlistId) return GRAPH_NEUTRAL_COLOR;
  return colors.get(playlistId) ?? GRAPH_NEUTRAL_COLOR;
}

export const sessionNodeId = (sessionId: string): string => sessionId;
export const conceptNodeId = (concept: string): string => `concept:${concept}`;

export interface GraphSessionInput {
  id: string;
  title?: string;
  channel?: string;
  playlistId?: string | null;
  concepts?: readonly string[] | null;
  noteCount?: number;
  updatedAt?: string;
}

export interface LibraryGraphInput {
  sessions: readonly GraphSessionInput[];
  playlists?: ReadonlyArray<Pick<PlaylistRecord, 'id' | 'title'>>;
}

/**
 * Builds the full library graph:
 * - `session` nodes (coloured by playlist group) and `concept` nodes
 * - `mentions` edges (session → concept)
 * - `related` edges between sessions weighted by the number of shared concepts
 */
export function buildLibraryGraph(input: LibraryGraphInput): LibraryGraph {
  const sessionsInput = Array.isArray(input?.sessions) ? input.sessions : [];
  const playlists = Array.isArray(input?.playlists) ? input.playlists : [];
  const colors = graphPlaylistColors(playlists);
  const playlistTitles = new Map<string, string>();
  for (const playlist of playlists) {
    if (typeof playlist?.id === 'string' && typeof playlist.title === 'string' && playlist.title.trim()) {
      playlistTitles.set(playlist.id, playlist.title.trim());
    }
  }

  const seenSessions = new Set<string>();
  const sessionNodes: GraphNode[] = [];
  const conceptWeights = new Map<string, number>();
  const sessionConcepts = new Map<string, string[]>();
  const mentions: GraphLink[] = [];

  const ordered = sessionsInput
    .filter((session): session is GraphSessionInput => Boolean(session) && typeof session.id === 'string' && session.id.length > 0)
    .slice()
    .sort((a, b) => compareText(a.id, b.id));

  for (const session of ordered) {
    if (seenSessions.has(session.id)) continue;
    seenSessions.add(session.id);
    const concepts = normalizeConcepts(session.concepts ?? []);
    sessionConcepts.set(session.id, concepts);
    const playlistId = typeof session.playlistId === 'string' && session.playlistId.length > 0 ? session.playlistId : null;
    sessionNodes.push({
      id: sessionNodeId(session.id),
      type: 'session',
      label: (session.title ?? '').trim() || 'Untitled session',
      sessionId: session.id,
      playlistId,
      playlistTitle: playlistId ? (playlistTitles.get(playlistId) ?? null) : null,
      color: colorForPlaylist(playlistId, colors),
      weight: concepts.length,
      subtitle: (session.channel ?? '').trim() || undefined,
    });
    for (const concept of concepts) {
      conceptWeights.set(concept, (conceptWeights.get(concept) ?? 0) + 1);
      mentions.push({
        id: `mentions:${session.id}:${concept}`,
        source: sessionNodeId(session.id),
        target: conceptNodeId(concept),
        type: 'mentions',
        weight: 1,
      });
    }
  }

  const conceptNodes: GraphNode[] = [...conceptWeights.keys()]
    .sort(compareText)
    .map((concept) => ({
      id: conceptNodeId(concept),
      type: 'concept' as const,
      label: concept,
      concept,
      color: GRAPH_CONCEPT_COLOR,
      weight: conceptWeights.get(concept) ?? 1,
    }));

  // Session ↔ session relatedness from shared concepts.
  const related: GraphLink[] = [];
  const sessionIds = [...sessionConcepts.keys()].sort(compareText);
  for (let i = 0; i < sessionIds.length; i += 1) {
    const a = sessionIds[i] as string;
    const conceptsA = new Set(sessionConcepts.get(a) ?? []);
    if (conceptsA.size === 0) continue;
    for (let j = i + 1; j < sessionIds.length; j += 1) {
      const b = sessionIds[j] as string;
      const shared = (sessionConcepts.get(b) ?? []).filter((concept) => conceptsA.has(concept)).length;
      if (shared === 0) continue;
      const [source, target] = compareText(a, b) <= 0 ? [a, b] : [b, a];
      related.push({
        id: `related:${source}:${target}`,
        source,
        target,
        type: 'related',
        weight: shared,
      });
    }
  }
  related.sort((x, y) => y.weight - x.weight || compareText(x.id, y.id));

  return {
    nodes: [...sessionNodes, ...conceptNodes],
    links: [...mentions, ...related],
  };
}

/** Sessions directly related to `sessionId`, ranked by shared concept count. */
export interface RelatedSession {
  sessionId: string;
  weight: number;
  sharedConcepts: string[];
}

export function relatedSessions(graph: LibraryGraph, sessionId: string): RelatedSession[] {
  const root = graph.nodes.find((node) => node.id === sessionNodeId(sessionId));
  if (!root) return [];
  const rootConcepts = new Set(
    graph.links
      .filter((link) => link.type === 'mentions' && link.source === sessionId)
      .map((link) => link.target.slice('concept:'.length)),
  );
  const results: RelatedSession[] = [];
  for (const link of graph.links) {
    if (link.type !== 'related') continue;
    let other: string | null = null;
    if (link.source === sessionId) other = link.target;
    else if (link.target === sessionId) other = link.source;
    if (!other) continue;
    const shared = graph.links
      .filter((m) => m.type === 'mentions' && m.source === other && rootConcepts.has(m.target.slice('concept:'.length)))
      .map((m) => m.target.slice('concept:'.length))
      .sort(compareText);
    results.push({ sessionId: other, weight: link.weight, sharedConcepts: shared });
  }
  return results.sort((a, b) => b.weight - a.weight || compareText(a.sessionId, b.sessionId));
}

/**
 * Compact ego-graph around one session: the session, all its concepts, its
 * strongest related sessions and those sessions' shared concepts.
 */
export function buildEgoGraph(
  graph: LibraryGraph,
  sessionId: string,
  options: { maxRelated?: number } = {},
): LibraryGraph {
  const maxRelated = Math.max(0, options.maxRelated ?? 5);
  const root = graph.nodes.find((node) => node.id === sessionNodeId(sessionId));
  if (!root) return { nodes: [], links: [] };
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const include = new Set<string>([root.id]);
  const rootConceptIds = new Set(
    graph.links.filter((link) => link.type === 'mentions' && link.source === root.id).map((link) => link.target),
  );
  for (const conceptId of rootConceptIds) include.add(conceptId);

  const relatedLinks = graph.links
    .filter((link) => link.type === 'related' && (link.source === root.id || link.target === root.id))
    .slice()
    .sort((a, b) => b.weight - a.weight || compareText(a.id, b.id))
    .slice(0, maxRelated);
  const includedRelatedIds = new Set<string>();
  for (const link of relatedLinks) {
    const other = link.source === root.id ? link.target : link.source;
    if (nodeById.has(other)) {
      include.add(other);
      includedRelatedIds.add(link.id);
    }
  }
  // Up to two extra concepts per related session for context (never nested sessions).
  for (const link of relatedLinks) {
    const other = link.source === root.id ? link.target : link.source;
    const extras = graph.links
      .filter((m) => m.type === 'mentions' && m.source === other && !include.has(m.target))
      .slice()
      .sort((a, b) => compareText(a.target, b.target))
      .slice(0, 2);
    for (const extra of extras) include.add(extra.target);
  }

  const nodes = graph.nodes.filter((node) => include.has(node.id));
  const links = graph.links.filter((link) => {
    if (!include.has(link.source) || !include.has(link.target)) return false;
    if (link.type === 'related') return includedRelatedIds.has(link.id);
    return link.type === 'mentions';
  });
  return { nodes, links };
}

/** Flattens graph input helpers for callers holding full SessionRecord rows. */
export function graphSessionsFromRecords(records: readonly SessionRecord[]): GraphSessionInput[] {
  return records.map((session) => ({
    id: session.id,
    title: session.title,
    channel: session.channel,
    playlistId: session.playlistId ?? null,
    concepts: session.concepts ?? [],
    noteCount: session.status === 'noted' ? 1 : 0,
    updatedAt: session.updatedAt,
  }));
}
