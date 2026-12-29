/**
 * Real Sarvam adapter barrel. Everything here talks to the public Sarvam API
 * (`https://api.sarvam.ai` by default) using the configured subscription key.
 */

export {
  SARVAM_DEFAULT_BASE_URL,
  SARVAM_PROXY_BASE_URL,
  SarvamApiError,
  isRetryableSarvamStatus,
  resolveSarvamConfig,
  resolveSarvamRuntimeConfig,
  subscriptionHeaders,
  bearerJsonHeaders,
  sarvamFetchText,
  sarvamFetchJson,
  sarvamFetchJsonOrText,
  isRecord,
  type SarvamConfig,
  type ResolvedSarvamConfig,
  type SarvamApiErrorOptions,
  type SarvamRequestInit,
  type SarvamTextResponse,
} from './config';

export {
  STT_CHUNK_LIMIT_SECONDS,
  STT_KEYTERM_MAX_CHARS,
  STT_KEYTERM_MAX_COUNT,
  ChunkDurationError,
  EmptyChunkError,
} from './limits';

export {
  DEFAULT_NOTE_LANGUAGE,
  DEFAULT_TRANSCRIPT_MODE,
  resolveTranscriptMode,
  resolveSttLanguageCode,
  resolveNoteLanguage,
  resolveDetectedLanguage,
  type TranscriptMode,
  type SarvamSessionFields,
} from './session';

export {
  SarvamTranscriber,
  createSarvamTranscriber,
  prepareSttKeyterms,
  buildSttSegments,
  SARVAM_TRANSCRIBER_PROVIDER,
  SARVAM_STT_MODEL,
  SARVAM_STT_PATH,
  type SarvamSttResponse,
} from './sarvam-transcriber';

export {
  SarvamMomentFilter,
  createSarvamMomentFilter,
  buildPrismRequestBody,
  buildPrismDecision,
  extractPrismProbability,
  extractPrismChoice,
  SARVAM_MOMENT_FILTER_PROVIDER,
  SARVAM_PRISM_MODEL,
  SARVAM_PRISM_PATH,
  type PrismRequestBody,
  type PrismSegmentChoice,
} from './sarvam-moment-filter';

export {
  SarvamTranslator,
  createSarvamTranslator,
  SARVAM_TRANSLATOR_PROVIDER,
  SARVAM_TRANSLATE_PATH,
  LOST_CODE_PLACEHOLDER_MESSAGE,
} from './sarvam-translator';

export {
  SarvamVision,
  createSarvamVision,
  dataUrlToBlob,
  extractDocAiText,
  buildVisionSummary,
  classifyVisionKind,
  SARVAM_VISION_PROVIDER,
  SARVAM_DOC_AI_MODEL,
  SARVAM_DOC_AI_EXTRACT_PATH,
  SARVAM_DOC_AI_INSTRUCTIONS,
  MAX_VISION_EXTRACTED_CHARS,
  MAX_VISION_SUMMARY_CHARS,
} from './sarvam-vision';

export {
  SarvamNoteSynthesizer,
  createSarvamNoteSynthesizer,
  buildSarvamNotePayload,
  extractAssistantContent,
  stripJsonCodeFence,
  extractJsonObject,
  parseSynthesizerReply,
  SARVAM_NOTE_SYNTHESIZER_PROVIDER,
  SARVAM_NOTE_MODEL,
  SARVAM_CHAT_PATH,
  SARVAM_SYSTEM_PROMPT,
  SYSTEM_PROMPT,
  MAX_NOTE_TRANSCRIPT_SEGMENTS,
  MAX_NOTE_TRANSCRIPT_CHARS,
  type SarvamNotePayload,
  type ParsedSynthesizerReply,
} from './sarvam-note-synthesizer';

export {
  SarvamEmbeddings,
  createSarvamEmbeddings,
  formatEmbeddingInput,
  cosineSimilarity,
  SARVAM_EMBEDDINGS_MODEL,
  SARVAM_EMBEDDINGS_PATH,
  SARVAM_EMBEDDINGS_BATCH_SIZE,
  MAX_EMBEDDING_INPUT_CHARS,
  type EmbeddingTask,
} from './sarvam-embeddings';

export {
  SarvamTts,
  createSarvamTts,
  resolveTtsLanguageCode,
  prepareTextForSpeech,
  splitTextForTts,
  decodeBase64Bytes,
  concatWavBuffers,
  SARVAM_TTS_MODEL,
  SARVAM_TTS_PATH,
  SARVAM_TTS_MAX_CHARS,
  SARVAM_TTS_SAMPLE_RATE,
  SARVAM_TTS_DEFAULT_SPEAKER,
  SARVAM_TTS_COHOST_SPEAKER,
  BULBUL_V3_SPEAKERS,
  type SarvamTtsOptions,
  type SarvamTtsResult,
} from './sarvam-tts';

export {
  CATEGORY_PROMPTS,
  VIDEO_CATEGORIES,
  SARVAM_PRISM_ROUTING_MODEL,
  SARVAM_PRISM_ROUTING_PATH,
  classifyVideoCategory,
  stripEmDashes,
  type VideoCategory,
  type CategoryPromptSet,
} from './prompts-v2';

export {
  SarvamPodcastGenerator,
  createSarvamPodcastGenerator,
  parsePodcastScript,
  type PodcastTurn,
  type PodcastRecapResult,
} from './sarvam-podcast';

export {
  SarvamChatResponder,
  createSarvamChatResponder,
  type RetrievedExcerpt,
} from './sarvam-chat';
