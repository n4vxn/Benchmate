/**
 * Semantic search, EmbeddingGemma 2 indexing & grounded RAG chat.
 *
 * Uses Sarvam's hosted `embeddinggemma-2` (`POST /v2/embeddings`) to turn
 * lecture transcripts and note sections into 768-dim vectors cached right in
 * IndexedDB (`embeddings` store). When a Sarvam key is configured, both
 * Session Chat and Library Chat retrieve the closest moments semantically and
 * answer with Sarvam-105B. Without a key (or offline), everything falls back
 * gracefully to the existing local matcher in `./chat`.
 */

import {
  SarvamChatResponder,
  SarvamEmbeddings,
  cosineSimilarity,
  type RetrievedExcerpt,
} from '../../adapters/sarvam';
import { formatTimestamp } from '../../shared/format';
import { loadSettings } from '../../shared/settings';
import { STORE_NAMES, openDatabase, requestToPromise, transactionDone } from '../../storage/db';
import { answerLibraryQuestion, answerSessionQuestion, type ChatAnswer } from './chat';
import { flattenLibrary, loadSessionBundle, loadVisibleLibrary } from './sessionLoader';
import type { ChatCitation, SessionBundle } from './types';

export interface EmbeddingRecord {
  id: string;
  sessionId: string;
  sessionTitle: string;
  kind: 'transcript' | 'note' | 'summary';
  startTime: number;
  label: string;
  text: string;
  textHash: string;
  vector: number[];
  updatedAt: string;
}

interface CandidateChunk {
  id: string;
  sessionId: string;
  sessionTitle: string;
  kind: 'transcript' | 'note' | 'summary';
  startTime: number;
  label: string;
  text: string;
  textHash: string;
}

function simpleHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function buildSessionChunks(bundle: SessionBundle): CandidateChunk[] {
  const sessionId = bundle.session.id;
  const sessionTitle = bundle.session.title?.trim() || 'Untitled lecture';
  const chunks: CandidateChunk[] = [];

  if (bundle.summaryMarkdown?.trim()) {
    const text = bundle.summaryMarkdown.trim().slice(0, 2000);
    chunks.push({
      id: `${sessionId}::summary`,
      sessionId,
      sessionTitle,
      kind: 'summary',
      startTime: 0,
      label: 'Summary',
      text,
      textHash: simpleHash(text),
    });
  }

  for (let i = 0; i < bundle.sections.length; i += 1) {
    const section = bundle.sections[i]!;
    const body = `${section.title}: ${section.markdown}`.replace(/\s+/g, ' ').trim().slice(0, 2200);
    if (body.length < 20) continue;
    chunks.push({
      id: `${sessionId}::note::${i}`,
      sessionId,
      sessionTitle,
      kind: 'note',
      startTime: 0,
      label: section.title || `Section ${i + 1}`,
      text: body,
      textHash: simpleHash(body),
    });
  }

  // Group kept transcript entries into ~4-line windows so each embedding carries rich context.
  const kept = bundle.transcript.filter((entry) => entry.kept && entry.text.trim().length > 0);
  const windowSize = 4;
  for (let i = 0; i < kept.length; i += windowSize) {
    const group = kept.slice(i, i + windowSize);
    const startTime = group[0]?.startTime ?? 0;
    const text = group.map((g) => g.text.trim()).join(' ').slice(0, 2000);
    if (text.length < 15) continue;
    chunks.push({
      id: `${sessionId}::tx::${Math.floor(i / windowSize)}`,
      sessionId,
      sessionTitle,
      kind: 'transcript',
      startTime,
      label: formatTimestamp(startTime),
      text,
      textHash: simpleHash(text),
    });
  }

  return chunks.slice(0, 64);
}

async function loadStoredEmbeddings(sessionId: string): Promise<EmbeddingRecord[]> {
  try {
    const db = await openDatabase();
    const tx = db.transaction([STORE_NAMES.embeddings], 'readonly');
    const index = tx.objectStore(STORE_NAMES.embeddings).index('sessionId');
    const rows = await requestToPromise<EmbeddingRecord[]>(index.getAll(sessionId));
    await transactionDone(tx);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

async function saveEmbeddings(records: readonly EmbeddingRecord[]): Promise<void> {
  if (records.length === 0) return;
  try {
    const db = await openDatabase();
    const tx = db.transaction([STORE_NAMES.embeddings], 'readwrite');
    const store = tx.objectStore(STORE_NAMES.embeddings);
    for (const record of records) {
      store.put(record);
    }
    await transactionDone(tx);
  } catch {
    // Non-fatal: search still uses in-memory vectors returned by this call.
  }
}

/** Ensures a session has up-to-date EmbeddingGemma 2 vectors cached in IndexedDB. */
export async function ensureSessionEmbeddings(
  bundle: SessionBundle,
  apiKey: string,
): Promise<EmbeddingRecord[]> {
  const candidates = buildSessionChunks(bundle);
  if (candidates.length === 0) return [];

  const existing = await loadStoredEmbeddings(bundle.session.id);
  const existingMap = new Map(existing.map((rec) => [rec.id, rec]));

  const fresh: EmbeddingRecord[] = [];
  const toEmbed: CandidateChunk[] = [];

  for (const chunk of candidates) {
    const cached = existingMap.get(chunk.id);
    if (cached && cached.textHash === chunk.textHash && cached.vector.length > 0) {
      fresh.push(cached);
    } else {
      toEmbed.push(chunk);
    }
  }

  if (toEmbed.length > 0) {
    const embedder = new SarvamEmbeddings({ apiKey });
    const vectors = await embedder.embed(
      toEmbed.map((c) => c.text),
      'document',
      toEmbed.map((c) => c.sessionTitle),
    );
    const now = new Date().toISOString();
    const created: EmbeddingRecord[] = toEmbed.map((chunk, i) => ({
      ...chunk,
      vector: vectors[i] ?? [],
      updatedAt: now,
    }));
    await saveEmbeddings(created);
    fresh.push(...created);
  }

  return fresh;
}

export interface SemanticChatResult extends ChatAnswer {
  mode: 'embeddinggemma-2' | 'local';
}

function toCitations(hits: readonly { record: EmbeddingRecord; score: number }[]): ChatCitation[] {
  const seen = new Set<string>();
  const citations: ChatCitation[] = [];
  for (const { record } of hits) {
    const key = `${record.sessionId}::${Math.round(record.startTime)}::${record.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    citations.push({
      sessionId: record.sessionId,
      sessionTitle: record.sessionTitle,
      startTime: record.startTime,
      label: record.label,
    });
    if (citations.length >= 4) break;
  }
  return citations;
}

async function resolveApiKey(explicitKey?: string): Promise<string> {
  if (typeof explicitKey === 'string') return explicitKey.trim();
  try {
    const settings = await loadSettings();
    return (settings.apiKey ?? '').trim();
  } catch {
    return '';
  }
}

/**
 * Answers a question over ONE lecture using EmbeddingGemma 2 retrieval +
 * Sarvam-105B synthesis when a Sarvam API key is saved; falls back to the
 * local matcher otherwise.
 */
export async function answerSessionQuestionSmart(
  bundle: SessionBundle,
  question: string,
  explicitApiKey?: string,
): Promise<SemanticChatResult> {
  const apiKey = await resolveApiKey(explicitApiKey);
  if (!apiKey) {
    const fallback = answerSessionQuestion(bundle, question);
    return { ...fallback, mode: 'local' };
  }

  try {
    const [records, queryVector] = await Promise.all([
      ensureSessionEmbeddings(bundle, apiKey),
      new SarvamEmbeddings({ apiKey }).embedQuery(question),
    ]);

    const ranked = records
      .map((record) => ({ record, score: cosineSimilarity(queryVector, record.vector) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 6);

    if (ranked.length === 0) {
      const fallback = answerSessionQuestion(bundle, question);
      return { ...fallback, mode: 'local' };
    }

    const excerpts: RetrievedExcerpt[] = ranked.map(({ record, score }) => ({
      sessionTitle: record.sessionTitle,
      timestampLabel: record.label,
      text: record.text,
      score,
    }));

    const responder = new SarvamChatResponder({ apiKey });
    const text = await responder.answer(question, excerpts, bundle.session.title || 'this lecture');
    return {
      text: text || answerSessionQuestion(bundle, question).text,
      citations: toCitations(ranked.slice(0, 4)),
      mode: 'embeddinggemma-2',
    };
  } catch {
    const fallback = answerSessionQuestion(bundle, question);
    return { ...fallback, mode: 'local' };
  }
}

/**
 * Answers a question across the ENTIRE lecture library using EmbeddingGemma 2
 * retrieval + Sarvam-105B synthesis when a Sarvam API key is saved.
 */
export async function answerLibraryQuestionSmart(
  question: string,
  explicitApiKey?: string,
): Promise<SemanticChatResult> {
  const apiKey = await resolveApiKey(explicitApiKey);
  if (!apiKey) {
    const fallback = await answerLibraryQuestion(question);
    return { ...fallback, mode: 'local' };
  }

  try {
    const library = await loadVisibleLibrary();
    const sessions = flattenLibrary(library).slice(0, 12);
    if (sessions.length === 0) {
      const fallback = await answerLibraryQuestion(question);
      return { ...fallback, mode: 'local' };
    }

    const bundles = (
      await Promise.all(sessions.map((s) => loadSessionBundle(s.item.id)))
    ).filter((b): b is SessionBundle => b !== null);

    const [allRecordsNested, queryVector] = await Promise.all([
      Promise.all(bundles.map((b) => ensureSessionEmbeddings(b, apiKey))),
      new SarvamEmbeddings({ apiKey }).embedQuery(question),
    ]);

    const ranked = allRecordsNested
      .flat()
      .map((record) => ({ record, score: cosineSimilarity(queryVector, record.vector) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 6);

    if (ranked.length === 0) {
      const fallback = await answerLibraryQuestion(question);
      return { ...fallback, mode: 'local' };
    }

    const excerpts: RetrievedExcerpt[] = ranked.map(({ record, score }) => ({
      sessionTitle: record.sessionTitle,
      timestampLabel: record.label,
      text: record.text,
      score,
    }));

    const responder = new SarvamChatResponder({ apiKey });
    const text = await responder.answer(question, excerpts, 'your lecture library');
    return {
      text: text || (await answerLibraryQuestion(question)).text,
      citations: toCitations(ranked.slice(0, 4)),
      mode: 'embeddinggemma-2',
    };
  } catch {
    const fallback = await answerLibraryQuestion(question);
    return { ...fallback, mode: 'local' };
  }
}

/**
 * Ranks other lectures semantically closest to `targetSessionId` using stored
 * EmbeddingGemma 2 summary/note vectors. Returns an empty array if offline or
 * no vectors exist yet.
 */
export async function computeSemanticRelatedSessions(
  targetSessionId: string,
  otherSessionIds: readonly string[],
): Promise<Array<{ sessionId: string; score: number }>> {
  try {
    const targetRecords = await loadStoredEmbeddings(targetSessionId);
    const targetVec = targetRecords.find((r) => r.kind === 'summary')?.vector ?? targetRecords[0]?.vector;
    if (!targetVec || targetVec.length === 0) return [];

    const scored: Array<{ sessionId: string; score: number }> = [];
    for (const id of otherSessionIds) {
      if (id === targetSessionId) continue;
      const rows = await loadStoredEmbeddings(id);
      const vec = rows.find((r) => r.kind === 'summary')?.vector ?? rows[0]?.vector;
      if (!vec || vec.length === 0) continue;
      scored.push({ sessionId: id, score: cosineSimilarity(targetVec, vec) });
    }
    return scored.sort((a, b) => b.score - a.score);
  } catch {
    return [];
  }
}
