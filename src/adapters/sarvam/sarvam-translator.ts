/**
 * SarvamTranslator — Markdown translation through Sarvam Translate / Mayura.
 *
 * Code fences and inline code are masked into ASCII placeholders before any
 * text is sent; the masked Markdown is split to the model's per-request
 * character limit, each chunk is sent to `POST /translate`, and the original
 * code is restored verbatim afterwards.
 */

import {
  maskMarkdownCode,
  resolveTranslateModel,
  splitMarkdownForTranslation,
  type ResolvedTranslateModel,
} from '../markdown-translate';
import { mapWithConcurrency } from '../text-helpers';
import type { TranslatorAdapter, TranslatorInput, TranslatorResult } from '../types';
import {
  isRecord,
  resolveSarvamConfig,
  sarvamFetchJson,
  SarvamApiError,
  subscriptionHeaders,
  type ResolvedSarvamConfig,
  type SarvamConfig,
} from './config';

export const SARVAM_TRANSLATOR_PROVIDER = 'sarvam-translate';
export const SARVAM_TRANSLATE_PATH = '/translate';
export const SARVAM_TRANSLATE_MAX_CONCURRENCY = 3;

// Convenience re-exports for callers that import this module directly.
export { SarvamApiError, type SarvamConfig } from './config';
export { maskMarkdownCode, resolveTranslateModel, splitMarkdownForTranslation } from '../markdown-translate';

export const LOST_CODE_PLACEHOLDER_MESSAGE = 'Translation lost a masked code placeholder';

interface SarvamTranslateResponse {
  translated_text?: unknown;
  translation?: unknown;
  translated?: unknown;
  output?: unknown;
}

function extractTranslatedText(response: unknown): string | null {
  if (typeof response === 'string') return response;
  if (!isRecord(response)) return null;
  const bag = response as SarvamTranslateResponse;
  for (const candidate of [bag.translated_text, bag.translation, bag.translated, bag.output]) {
    if (typeof candidate === 'string') return candidate;
  }
  const nested = response.data;
  if (isRecord(nested)) return extractTranslatedText(nested);
  return null;
}

export class SarvamTranslator implements TranslatorAdapter {
  readonly provider: string = SARVAM_TRANSLATOR_PROVIDER;
  private readonly config: ResolvedSarvamConfig;

  constructor(config: SarvamConfig) {
    this.config = resolveSarvamConfig(config);
  }

  async translateMarkdown(input: TranslatorInput): Promise<TranslatorResult> {
    const resolved: ResolvedTranslateModel = resolveTranslateModel(
      input.targetLanguageCode,
      input.preferredModel ?? 'auto',
    );
    const provider: TranslatorResult['provider'] = resolved.model === 'mayura:v1' ? 'mayura' : 'sarvam-translate';
    const markdown = typeof input?.markdown === 'string' ? input.markdown : '';

    // Empty Markdown needs no network call at all.
    if (!markdown.trim()) {
      return { markdown, provider, model: resolved.model };
    }

    const { masked, tokens } = maskMarkdownCode(markdown);
    const chunks = splitMarkdownForTranslation(masked, resolved.maxChars);
    const sourceLanguageCode =
      typeof input.sourceLanguageCode === 'string' && input.sourceLanguageCode.trim()
        ? input.sourceLanguageCode.trim()
        : 'auto';
    const targetLanguageCode = typeof input.targetLanguageCode === 'string' ? input.targetLanguageCode.trim() : '';
    const headers = subscriptionHeaders(this.config.apiKey, { 'Content-Type': 'application/json' });

    const translatedChunks = await mapWithConcurrency(chunks, SARVAM_TRANSLATE_MAX_CONCURRENCY, async (chunk, index) => {
      const body = {
        input: chunk,
        source_language_code: sourceLanguageCode,
        target_language_code: targetLanguageCode,
        model: resolved.model,
        mode: resolved.mode,
      };
      const response = await sarvamFetchJson<unknown>(
        this.config,
        SARVAM_TRANSLATE_PATH,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        },
        `Sarvam translate (chunk ${index + 1}/${chunks.length})`,
      );
      const translated = extractTranslatedText(response);
      if (translated === null) {
        throw new SarvamApiError('Sarvam translate returned no translated text', { status: 0, retryable: false });
      }
      return translated;
    });

    const joined = translatedChunks
      .map((chunk, i) => (i > 0 && !/\s$/.test(translatedChunks[i - 1] ?? '') && !/^\s/.test(chunk) ? `\n${chunk}` : chunk))
      .join('');
    for (const entry of tokens) {
      if (!joined.includes(entry.token)) {
        throw new SarvamApiError(LOST_CODE_PLACEHOLDER_MESSAGE, { status: 0, retryable: false });
      }
    }

    let restored = joined;
    for (const entry of tokens) {
      restored = restored.split(entry.token).join(entry.original);
    }

    return { markdown: restored, provider, model: resolved.model };
  }
}

export function createSarvamTranslator(config: SarvamConfig): SarvamTranslator {
  return new SarvamTranslator(config);
}
