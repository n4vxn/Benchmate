/**
 * Request limits and validation errors shared by the Sarvam adapters.
 */

/** Sarvam Saaras batch STT accepts audio chunks strictly shorter than this many seconds. */
export const STT_CHUNK_LIMIT_SECONDS = 29;

/** Maximum characters per keyterm accepted by the STT endpoint. */
export const STT_KEYTERM_MAX_CHARS = 64;

/** Maximum number of keyterms forwarded to the STT endpoint. */
export const STT_KEYTERM_MAX_COUNT = 50;

/** Thrown before any network call when an audio chunk's timeline duration is not < 29s (or is not finite). */
export class ChunkDurationError extends Error {
  readonly code = 'CHUNK_TOO_LONG' as const;
  readonly durationSeconds: number;

  constructor(durationSeconds: number, chunkId?: string) {
    const durationText = Number.isFinite(durationSeconds) ? `${durationSeconds}s` : String(durationSeconds);
    super(
      `Audio chunk${chunkId ? ` ${chunkId}` : ''} is ${durationText} long; Sarvam STT requires each chunk to be strictly shorter than ${STT_CHUNK_LIMIT_SECONDS}s.`,
    );
    this.name = 'ChunkDurationError';
    this.durationSeconds = durationSeconds;
  }
}

/** Thrown before any network call when an audio chunk has no audio bytes. */
export class EmptyChunkError extends Error {
  readonly code = 'EMPTY_CHUNK' as const;
  readonly chunkId: string | null;

  constructor(chunkId?: string) {
    super(`Audio chunk${chunkId ? ` ${chunkId}` : ''} is empty (0 bytes); refusing to send it to Sarvam STT.`);
    this.name = 'EmptyChunkError';
    this.chunkId = chunkId ?? null;
  }
}
