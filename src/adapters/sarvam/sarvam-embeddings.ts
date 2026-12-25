/**
 * Sarvam EmbeddingGemma 2 adapter (`POST /v2/embeddings`).
 *
 * Maps text passages and search queries into unit-length 768-dimensional
 * vectors across 100+ languages (including Indian languages & code-mixed text).
 *
 * Important: EmbeddingGemma 2 expects explicit task prefixes on every input.
 */

import { mapWithConcurrency } from '../text-helpers';
import {
  SarvamApiError,
  bearerJsonHeaders,
  isRecord,
  resolveSarvamConfig,
  sarvamFetchJson,
  type ResolvedSarvamConfig,
  type SarvamConfig,
} from './config';

export const SARVAM_EMBEDDINGS_MODEL = 'embeddinggemma-2';
export const SARVAM_EMBEDDINGS_PATH = '/v2/embeddings';
export const SARVAM_EMBEDDINGS_BATCH_SIZE = 32;
export const MAX_EMBEDDING_INPUT_CHARS = 6000;
export const SARVAM_EMBEDDINGS_MAX_CONCURRENCY = 3;

export type EmbeddingTask = 'document' | 'query' | 'similarity' | 'clustering';

export function formatEmbeddingInput(text: string, task: EmbeddingTask, title?: string): string {
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, MAX_EMBEDDING_INPUT_CHARS);
  switch (task) {
    case 'document': {
      const safeTitle = title?.replace(/\s+/g, ' ').trim() || 'none';
      return `title: ${safeTitle} | text: ${clean}`;
    }
    case 'query':
      return `task: search result | query: ${clean}`;
    case 'similarity':
      return `task: sentence similarity | query: ${clean}`;
    case 'clustering':
      return `task: clustering | query: ${clean}`;
  }
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

interface RawEmbeddingsResponse {
  data?: Array<{
    embedding?: unknown;
    index?: number;
  }>;
}

export class SarvamEmbeddings {
  readonly model = SARVAM_EMBEDDINGS_MODEL;
  private readonly config: ResolvedSarvamConfig;

  constructor(config: SarvamConfig | ResolvedSarvamConfig) {
    this.config = 'fetchImpl' in config && 'baseUrl' in config && 'pollIntervalMs' in config
      ? (config as ResolvedSarvamConfig)
      : resolveSarvamConfig(config);
  }

  /** Embeds a list of raw texts with the specified EmbeddingGemma 2 task prefix. */
  async embed(texts: readonly string[], task: EmbeddingTask = 'document', titles?: readonly string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const results: number[][] = new Array(texts.length);
    const batches: Array<{ start: number; slice: string[] }> = [];
    for (let start = 0; start < texts.length; start += SARVAM_EMBEDDINGS_BATCH_SIZE) {
      batches.push({ start, slice: texts.slice(start, start + SARVAM_EMBEDDINGS_BATCH_SIZE) });
    }

    await mapWithConcurrency(batches, SARVAM_EMBEDDINGS_MAX_CONCURRENCY, async ({ start, slice }) => {
      const formatted = slice.map((text, offset) =>
        formatEmbeddingInput(text, task, titles?.[start + offset]),
      );

      const response = await sarvamFetchJson<RawEmbeddingsResponse>(
        this.config,
        SARVAM_EMBEDDINGS_PATH,
        {
          method: 'POST',
          headers: bearerJsonHeaders(this.config.apiKey),
          body: JSON.stringify({
            model: SARVAM_EMBEDDINGS_MODEL,
            input: formatted,
          }),
        },
        'Sarvam EmbeddingGemma 2',
      );

      if (!isRecord(response) || !Array.isArray(response.data)) {
        throw new SarvamApiError('Sarvam EmbeddingGemma 2: missing data array in response', {
          status: 200,
          retryable: false,
        });
      }

      const data = response.data;
      for (let i = 0; i < data.length; i += 1) {
        const item = data[i];
        const targetIdx = typeof item?.index === 'number' ? start + item.index : start + i;
        if (targetIdx < 0 || targetIdx >= texts.length) continue;
        if (!Array.isArray(item?.embedding)) {
          throw new SarvamApiError('Sarvam EmbeddingGemma 2: embedding vector is not an array', {
            status: 200,
            retryable: false,
          });
        }
        results[targetIdx] = item.embedding.map((v: unknown) =>
          typeof v === 'number' && Number.isFinite(v) ? v : 0,
        );
      }
    });

    return results.map((vec) => vec ?? []);
  }

  async embedQuery(query: string): Promise<number[]> {
    const [vector] = await this.embed([query], 'query');
    return vector ?? [];
  }
}

export function createSarvamEmbeddings(config: SarvamConfig): SarvamEmbeddings {
  return new SarvamEmbeddings(config);
}
