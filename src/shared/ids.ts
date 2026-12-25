/** Deterministic id helpers. One session per YouTube video is an engine invariant. */

export function sessionIdForVideo(videoId: string): string {
  return `session_${videoId}`;
}

export function videoIdFromSessionId(sessionId: string): string | null {
  return sessionId.startsWith('session_') ? sessionId.slice('session_'.length) || null : null;
}

export function randomId(prefix: string): string {
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${uuid}`;
}

export function chunkIdFor(sessionId: string, runId: string, seq: number): string {
  return `${sessionId}__${runId}__${String(seq).padStart(6, '0')}`;
}

/** Deterministic quiz card id for a session + question, so regenerating notes can upsert. */
export function quizCardId(sessionId: string, question: string): string {
  const normalized = question.toLowerCase().replace(/\s+/g, ' ').trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `quiz_${sessionId}_${hash.toString(36)}`;
}
