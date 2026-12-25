/**
 * Public entry point for the adapter layer.
 *
 * `createAdapters()` returns the local mock pipeline (no network calls, fully
 * deterministic). Swap in real providers here without touching the background
 * service worker, which only depends on the contracts in `./types`.
 */

import type { AdapterRegistry } from './types';
import { MockTranscriber, createMockTranscriber } from './mock/mock-transcriber';
import { MockMomentFilter, createMockMomentFilter } from './mock/mock-moment-filter';
import { MockVision, createMockVision } from './mock/mock-vision';
import { MockNoteSynthesizer, createMockNoteSynthesizer } from './mock/mock-note-synthesizer';
import { MockTranslator, createMockTranslator } from './mock/mock-translator';
import { SarvamTranscriber } from './sarvam/sarvam-transcriber';
import { SarvamMomentFilter } from './sarvam/sarvam-moment-filter';
import { SarvamVision } from './sarvam/sarvam-vision';
import { SarvamNoteSynthesizer } from './sarvam/sarvam-note-synthesizer';
import { SarvamTranslator } from './sarvam/sarvam-translator';
import { resolveSarvamConfig, resolveSarvamRuntimeConfig, type SarvamConfig } from './sarvam/config';

export * from './types';
export { buildKeyterms, isKeytermStopword } from './keyterms';

export {
  maskMarkdownCode,
  splitMarkdownForTranslation,
  resolveTranslateModel,
  findPlaceholderRanges,
  makeCodePlaceholder,
  MAYURA_LANGUAGE_CODES,
  SARVAM_TRANSLATE_EXTENDED_LANGUAGE_CODES,
  MAYURA_MAX_CHARS,
  SARVAM_TRANSLATE_MAX_CHARS,
  CODE_PLACEHOLDER_PREFIX,
  CODE_PLACEHOLDER_SUFFIX,
  CODE_PLACEHOLDER_REGEX,
  type MaskedCodeToken,
  type MaskedMarkdown,
  type PlaceholderRange,
  type ResolvedTranslateModel,
  type TranslateMode,
  type TranslateModelId,
} from './markdown-translate';

export {
  MockTranscriber,
  createMockTranscriber,
  buildMockTranscript,
  MOCK_TRANSCRIBER_PROVIDER,
} from './mock/mock-transcriber';
export {
  MockMomentFilter,
  createMockMomentFilter,
  buildMockMomentDecisions,
  evaluateMoment,
  MOCK_MOMENT_FILTER_PROVIDER,
  MIN_SUBSTANTIVE_CHARS,
} from './mock/mock-moment-filter';
export {
  MockVision,
  createMockVision,
  buildMockVisionResults,
  MOCK_VISION_PROVIDER,
} from './mock/mock-vision';
export {
  MockNoteSynthesizer,
  createMockNoteSynthesizer,
  buildMockNoteDraft,
  sampleEvenly,
  conciseTakeaway,
  deriveMomentHeading,
  findVisionForRange,
  findVisionForMoment,
  MOCK_NOTE_SYNTHESIZER_PROVIDER,
} from './mock/mock-note-synthesizer';
export {
  MockTranslator,
  createMockTranslator,
  MOCK_TRANSLATOR_PROVIDER,
} from './mock/mock-translator';

export * from './sarvam';

/** Builds the default adapter registry: the bundled deterministic mock pipeline. */
export function createAdapters(): AdapterRegistry {
  return {
    transcriber: createMockTranscriber(),
    momentFilter: createMockMomentFilter(),
    vision: createMockVision(),
    synthesizer: createMockNoteSynthesizer(),
    translator: createMockTranslator(),
  };
}

/**
 * Builds the real Sarvam registry (Saaras v4 STT, Prism moment filter, Doc AI
 * vision, 105B note synthesis, Mayura/Sarvam Translate). Throws when `apiKey`
 * is empty after trimming.
 */
export function createSarvamAdapters(config: SarvamConfig): AdapterRegistry {
  const resolved = resolveSarvamConfig(config);
  return {
    transcriber: new SarvamTranscriber(resolved),
    momentFilter: new SarvamMomentFilter(resolved),
    vision: new SarvamVision(resolved),
    synthesizer: new SarvamNoteSynthesizer(resolved),
    translator: new SarvamTranslator(resolved),
  };
}

/**
 * Chooses the real Sarvam registry:
 * - If a user API key is saved, calls `https://api.sarvam.ai` directly.
 * - Otherwise routes through the Benchmate Cloudflare Worker proxy so every
 *   feature works out of the box with zero key setup.
 */
export function createAdaptersForSettings(apiKey: string): AdapterRegistry {
  return createSarvamAdapters(resolveSarvamRuntimeConfig(apiKey));
}

/** Convenience constants: provider ids reported by the default registry. */
export const MOCK_ADAPTER_PROVIDERS = {
  transcriber: 'mock-transcriber',
  momentFilter: 'mock-moment-filter',
  vision: 'mock-vision',
  synthesizer: 'mock-note-synthesizer',
  translator: 'mock-translator',
} as const;

/** Convenience constants: provider ids reported by the real Sarvam registry. */
export const SARVAM_ADAPTER_PROVIDERS = {
  transcriber: 'sarvam-saaras-v4',
  momentFilter: 'sarvam-prism',
  vision: 'sarvam-doc-ai',
  synthesizer: 'sarvam-105b',
  translator: 'sarvam-translate',
} as const;

// Keep the class references reachable for consumers that prefer `new` over factories.
export const MOCK_ADAPTER_CLASSES = {
  transcriber: MockTranscriber,
  momentFilter: MockMomentFilter,
  vision: MockVision,
  synthesizer: MockNoteSynthesizer,
  translator: MockTranslator,
} as const;

/** Class references for the real Sarvam adapters (construct with a SarvamConfig). */
export const SARVAM_ADAPTER_CLASSES = {
  transcriber: SarvamTranscriber,
  momentFilter: SarvamMomentFilter,
  vision: SarvamVision,
  synthesizer: SarvamNoteSynthesizer,
  translator: SarvamTranslator,
} as const;
