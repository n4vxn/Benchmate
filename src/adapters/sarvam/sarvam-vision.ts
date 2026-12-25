/**
 * SarvamVision — real frame understanding through Sarvam Doc AI.
 *
 * Each frame is uploaded as an extraction job (`sarvam-vision-v1`, basic mode,
 * JSON output), polled until completion, and its results reduced to readable
 * text + a heuristic kind. Any per-frame failure falls back to the local mock
 * placeholder so the note pipeline always receives one result per frame (in
 * the original frame order).
 */

import type { FrameRecord, VideoMetadata } from '../../shared/types';
import type { VisionAdapter, VisionInput, VisionResult } from '../types';
import { buildMockVisionResults } from '../mock/mock-vision';
import { cleanInline } from '../mock/mock-fixtures';
import {
  isRecord,
  resolveSarvamConfig,
  sarvamFetchJson,
  sarvamFetchJsonOrText,
  SarvamApiError,
  subscriptionHeaders,
  type ResolvedSarvamConfig,
  type SarvamConfig,
} from './config';

export const SARVAM_VISION_PROVIDER = 'sarvam-doc-ai';
export const SARVAM_DOC_AI_MODEL = 'sarvam-vision-v1';
export const SARVAM_DOC_AI_EXTRACT_PATH = '/doc-ai/v1/job/extract';

// Convenience re-exports for callers that import this module directly.
export { SarvamApiError, type SarvamConfig } from './config';
export const SARVAM_DOC_AI_INSTRUCTIONS =
  'Extract visible code blocks, slide headings, bullet points, and math formulas verbatim.';
export const MAX_VISION_EXTRACTED_CHARS = 800;
export const MAX_VISION_SUMMARY_CHARS = 160;

const FINAL_FAILURE_STATUSES = new Set(['failed', 'rejected']);
const FINAL_SUCCESS_STATUSES = new Set(['completed', 'partially_completed']);

/* -------------------------------------------------------------------------- */
/* Frame decoding                                                             */
/* -------------------------------------------------------------------------- */

/** Decodes a `data:` URL into a Blob. Empty or malformed input yields an empty Blob. */
export function dataUrlToBlob(dataUrl: string, fallbackMime = 'image/jpeg'): Blob {
  const raw = typeof dataUrl === 'string' ? dataUrl : '';
  if (!raw) return new Blob([], { type: fallbackMime });
  const match = /^data:([^,]*),([\s\S]*)$/.exec(raw);
  if (!match) return new Blob([], { type: fallbackMime });

  const meta = match[1];
  const payload = match[2];
  const isBase64 = /;base64$/i.test(meta);
  const mime = meta.replace(/;base64$/i, '').split(';')[0]?.trim() || fallbackMime;

  try {
    if (isBase64) {
      const binary = atob(payload.replace(/\s+/g, ''));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(payload)], { type: mime });
  } catch {
    return new Blob([], { type: mime });
  }
}

function normalizedMime(frame: FrameRecord, blob: Blob): string {
  const raw = (frame.mimeType || blob.type || 'image/jpeg').split(';')[0]?.trim().toLowerCase() || 'image/jpeg';
  return raw;
}

function fileNameForMime(mime: string): string {
  if (mime === 'image/png') return 'frame.png';
  if (mime === 'image/svg+xml') return 'frame.svg';
  return 'frame.jpg';
}

function appendFile(form: FormData, blob: Blob, fileName: string, mime: string): void {
  if (typeof File !== 'undefined') {
    try {
      form.append('file', new File([blob], fileName, { type: blob.type || mime }));
      return;
    } catch {
      // Fall through to the filename argument form.
    }
  }
  form.append('file', blob, fileName);
}

/* -------------------------------------------------------------------------- */
/* Results parsing                                                            */
/* -------------------------------------------------------------------------- */

const PRIORITY_CONTENT_KEYS = [
  'markdown',
  'extracted_text',
  'text',
  'content',
  'transcription',
  'transcript',
  'result',
  'results',
  'pages',
  'data',
  'output',
  'outputs',
  'sections',
  'blocks',
  'items',
  'elements',
  'cells',
  'rows',
  'lines',
  'value',
  'values',
] as const;

const SKIPPED_RESULT_KEYS = new Set([
  'job_id',
  'jobid',
  'id',
  'status',
  'state',
  'request_id',
  'model',
  'output_format',
  'format',
  'mode',
  'error',
  'errors',
  'warnings',
  'usage',
  'metadata',
  'created_at',
  'updated_at',
  'completed_at',
  'page_number',
  'page_count',
  'page_index',
  'index',
  'type',
  'kind',
  'mime_type',
  'message',
  'role',
  'finish_reason',
  'confidence',
]);

function collectTextValues(value: unknown, out: string[], budget: { remaining: number }, depth = 0): void {
  if (budget.remaining <= 0 || depth > 12) return;
  if (typeof value === 'string') {
    const trimmed = value.replace(/\r\n?/g, '\n').trim();
    if (!trimmed) return;
    out.push(trimmed);
    budget.remaining -= trimmed.length;
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) collectTextValues(item, out, budget, depth + 1);
    return;
  }
  if (!isRecord(value)) return;

  const keys = Object.keys(value);
  const priority = PRIORITY_CONTENT_KEYS.filter((key) => key in value);
  const rest = keys.filter((key) => !(PRIORITY_CONTENT_KEYS as readonly string[]).includes(key));
  for (const key of [...priority, ...rest]) {
    if (SKIPPED_RESULT_KEYS.has(key.toLowerCase())) continue;
    collectTextValues(value[key], out, budget, depth + 1);
  }
}

/**
 * Recursively extracts readable text from a Doc AI results payload (JSON or
 * raw text), joining blocks with newlines and capping the result at ~800 chars.
 */
export function extractDocAiText(payload: unknown): string {
  if (typeof payload === 'string') {
    const clean = payload.replace(/\r\n?/g, '\n').trim();
    return clean.length > MAX_VISION_EXTRACTED_CHARS ? clean.slice(0, MAX_VISION_EXTRACTED_CHARS).trimEnd() : clean;
  }
  const pieces: string[] = [];
  collectTextValues(payload, pieces, { remaining: MAX_VISION_EXTRACTED_CHARS * 4 });
  const joined = pieces
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (joined.length <= MAX_VISION_EXTRACTED_CHARS) return joined;
  return joined.slice(0, MAX_VISION_EXTRACTED_CHARS).trimEnd();
}

/** Short single-line summary: the first 160 characters of the extracted text. */
export function buildVisionSummary(extractedText: string): string {
  const clean = cleanInline(extractedText);
  return clean.length > MAX_VISION_SUMMARY_CHARS ? clean.slice(0, MAX_VISION_SUMMARY_CHARS).trim() : clean;
}

const CODE_HINT = /\b(?:function|const|def|class|let|var|return|import|export|async|await|public|private|interface|struct|typedef|println?|console|printf?)\b|=>|[{}]|;\s*$/m;
const FORMULA_HINT = /[=^]|∑|∫|√|\bsqrt\b|\\frac|\b(?:alpha|beta|gamma|theta|lambda|pi|sigma|omega)\b|[π±≤≥≈∞]/i;
const SLIDE_HINT =
  /(^|\n)\s*(?:#{1,6}\s|[-*•▪◦–]\s|\d+[.)]\s)|\b(?:slide|slides|agenda|outline|objectives?|summary|introduction|conclusion|takeaways?|key\s+points?)\b/i;
const DIAGRAM_HINT =
  /\b(?:diagram|flowchart|flow\s*chart|chart|graph|graphs|architecture|pipeline|workflow|schematic|figure|axis|axes|venn|tree|network)\b|→|->|-->/i;

/** Heuristic classification of extracted frame text. */
export function classifyVisionKind(extractedText: string): VisionResult['kind'] {
  const text = typeof extractedText === 'string' ? extractedText.trim() : '';
  if (!text) return 'unknown';
  if (CODE_HINT.test(text)) return 'code';
  if (FORMULA_HINT.test(text)) return 'formula';
  if (SLIDE_HINT.test(text)) return 'slide';
  if (DIAGRAM_HINT.test(text)) return 'diagram';
  return 'text';
}

function readJobId(response: unknown): string | null {
  if (!isRecord(response)) return null;
  for (const key of ['job_id', 'jobId', 'id']) {
    const value = response[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function readJobStatus(response: unknown): string {
  if (typeof response === 'string') return response.trim().toLowerCase();
  if (!isRecord(response)) return '';
  for (const key of ['status', 'job_status', 'state']) {
    const value = response[key];
    if (typeof value === 'string' && value.trim()) return value.trim().toLowerCase();
  }
  return '';
}

/* -------------------------------------------------------------------------- */
/* Adapter                                                                    */
/* -------------------------------------------------------------------------- */

export class SarvamVision implements VisionAdapter {
  readonly provider: string = SARVAM_VISION_PROVIDER;
  private readonly config: ResolvedSarvamConfig;

  constructor(config: SarvamConfig) {
    this.config = resolveSarvamConfig(config);
  }

  async analyzeFrames(input: VisionInput): Promise<VisionResult[]> {
    const frames = Array.isArray(input?.frames) ? input.frames.filter(Boolean) : [];
    const metadata = input?.metadata ?? ({} as VideoMetadata);
    const results: VisionResult[] = [];

    for (const frame of frames) {
      try {
        results.push(await this.analyzeFrame(frame));
      } catch {
        // Never let one bad frame break the note: fall back to the local placeholder.
        const fallback = buildMockVisionResults([frame], metadata)[0];
        results.push(
          fallback ?? {
            frameId: typeof frame.id === 'string' ? frame.id : '',
            timestamp: typeof frame.timestamp === 'number' && Number.isFinite(frame.timestamp) ? Math.max(0, frame.timestamp) : 0,
            kind: 'unknown',
            extractedText: '[Mock OCR] Frame placeholder (Sarvam Doc AI was unavailable).',
            summary: 'Sarvam Doc AI placeholder: frame content was not read.',
            confidence: 0.35,
            provider: 'mock-vision',
          },
        );
      }
    }
    return results;
  }

  private async analyzeFrame(frame: FrameRecord): Promise<VisionResult> {
    const headers = subscriptionHeaders(this.config.apiKey);
    const blob = dataUrlToBlob(frame.dataUrl, frame.mimeType || 'image/jpeg');
    const mime = normalizedMime(frame, blob);
    const fileName = fileNameForMime(mime);

    const form = new FormData();
    appendFile(form, blob, fileName, mime);
    form.append('model', SARVAM_DOC_AI_MODEL);
    form.append('output_format', 'json');
    form.append('mode', 'basic');
    form.append('instructions', SARVAM_DOC_AI_INSTRUCTIONS);

    // 1) Submit the extraction job.
    const submitted = await sarvamFetchJson<unknown>(
      this.config,
      SARVAM_DOC_AI_EXTRACT_PATH,
      { method: 'POST', headers, body: form },
      `Sarvam Doc AI submit (${frame.id})`,
    );
    const jobId = readJobId(submitted);
    if (!jobId) {
      throw new SarvamApiError('Sarvam Doc AI did not return a job_id', { status: 0, retryable: false });
    }

    // 2) Poll until a terminal status or timeout.
    const jobPath = `/doc-ai/v1/job/${encodeURIComponent(jobId)}`;
    const pollIntervalMs = this.config.pollIntervalMs;
    const pollTimeoutMs = this.config.pollTimeoutMs;
    const maxPolls = Math.max(1, Math.ceil(pollTimeoutMs / Math.max(1, pollIntervalMs)) + 1);
    const deadline = Date.now() + pollTimeoutMs;
    let finalStatus: 'completed' | 'partially_completed' | null = null;

    for (let attempt = 1; attempt <= maxPolls; attempt += 1) {
      const statusResponse = await sarvamFetchJson<unknown>(
        this.config,
        `${jobPath}/status`,
        { method: 'GET', headers },
        `Sarvam Doc AI status (${jobId})`,
      );
      const status = readJobStatus(statusResponse);
      if (FINAL_SUCCESS_STATUSES.has(status)) {
        finalStatus = status as 'completed' | 'partially_completed';
        break;
      }
      if (FINAL_FAILURE_STATUSES.has(status)) {
        throw new SarvamApiError(`Sarvam Doc AI job ${jobId} ${status}`, { status: 0, retryable: false });
      }
      if (Date.now() >= deadline || attempt === maxPolls) {
        throw new SarvamApiError(
          `Sarvam Doc AI job ${jobId} timed out after ${pollTimeoutMs}ms (last status: ${status || 'unknown'})`,
          { status: 0, retryable: true },
        );
      }
      await this.config.sleepFn(pollIntervalMs);
    }
    if (finalStatus === null) {
      throw new SarvamApiError(`Sarvam Doc AI job ${jobId} timed out after ${pollTimeoutMs}ms`, { status: 0, retryable: true });
    }

    // 3) Fetch results (JSON or raw text).
    const resultsPayload = await sarvamFetchJsonOrText<unknown>(
      this.config,
      `${jobPath}/results`,
      { method: 'GET', headers },
      `Sarvam Doc AI results (${jobId})`,
    );
    const extractedText = extractDocAiText(resultsPayload);

    return {
      frameId: typeof frame.id === 'string' ? frame.id : '',
      timestamp: typeof frame.timestamp === 'number' && Number.isFinite(frame.timestamp) ? Math.max(0, frame.timestamp) : 0,
      kind: classifyVisionKind(extractedText),
      extractedText,
      summary: buildVisionSummary(extractedText),
      confidence: finalStatus === 'completed' ? 0.8 : 0.55,
      provider: this.provider,
    };
  }
}

export function createSarvamVision(config: SarvamConfig): SarvamVision {
  return new SarvamVision(config);
}
