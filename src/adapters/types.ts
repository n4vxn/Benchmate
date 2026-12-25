/**
 * Pluggable AI adapter contracts for the Ambient Notes pipeline.
 *
 * The background service worker depends only on these interfaces, never on a
 * concrete provider. The bundled mock implementations live in `./mock/` and
 * make zero external network calls; real adapters (e.g. Sarvam) can be swapped
 * in through `createAdapters()` in `./index.ts`.
 */

import type {
  AudioChunkRecord,
  FrameRecord,
  PlaylistRecord,
  QuizQuestionDraft,
  ReviewQuestion,
  SessionRecord,
  TimelineEntry,
  TranslationSource,
  VideoMetadata,
} from '../shared/types';

/* -------------------------------------------------------------------------- */
/* Transcription                                                              */
/* -------------------------------------------------------------------------- */

export interface TranscriberInput {
  chunks: AudioChunkRecord[];
  keyterms: string[];
  metadata: VideoMetadata;
  session: SessionRecord;
}

export interface TranscriptSegment {
  id: string;
  startTime: number;
  endTime: number;
  text: string;
  confidence: number;
  chunkId: string | null;
}

export interface TranscriptionResult {
  segments: TranscriptSegment[];
  provider: string;
  languageCode: string;
}

export interface TranscriberAdapter {
  readonly provider: string;
  transcribe(input: TranscriberInput): Promise<TranscriptionResult>;
}

/* -------------------------------------------------------------------------- */
/* Moment filtering                                                           */
/* -------------------------------------------------------------------------- */

export interface MomentFilterInput {
  segments: TranscriptSegment[];
  metadata: VideoMetadata;
}

export interface MomentDecision {
  segmentId: string;
  startTime: number;
  endTime: number;
  text: string;
  keep: boolean;
  reason: string;
  importance: number;
  shouldCaptureFrame: boolean;
}

export interface MomentFilterResult {
  decisions: MomentDecision[];
  kept: MomentDecision[];
  skipped: MomentDecision[];
  provider: string;
}

export interface MomentFilterAdapter {
  readonly provider: string;
  filter(input: MomentFilterInput): Promise<MomentFilterResult>;
}

/* -------------------------------------------------------------------------- */
/* Vision                                                                     */
/* -------------------------------------------------------------------------- */

export interface VisionInput {
  frames: FrameRecord[];
  metadata: VideoMetadata;
}

export interface VisionResult {
  frameId: string;
  timestamp: number;
  kind: 'slide' | 'code' | 'formula' | 'diagram' | 'text' | 'unknown';
  extractedText: string;
  summary: string;
  confidence: number;
  provider: string;
}

export interface VisionAdapter {
  readonly provider: string;
  analyzeFrames(input: VisionInput): Promise<VisionResult[]>;
}

/* -------------------------------------------------------------------------- */
/* Note synthesis                                                             */
/* -------------------------------------------------------------------------- */

export interface NoteSynthesizerInput {
  metadata: VideoMetadata;
  playlist: PlaylistRecord | null;
  session: SessionRecord;
  /** Optional translation note surfaced in the draft when present. */
  translationNote?: string;
  transcript: TranscriptSegment[];
  decisions: MomentDecision[];
  kept: MomentDecision[];
  skippedCount: number;
  visionResults: VisionResult[];
  frames: FrameRecord[];
  chunkCount: number;
  bufferedSeconds: number;
  generatedAt: string;
  adapters: { transcriber: string; momentFilter: string; vision: string; synthesizer: string };
}

export interface GeneratedNoteDraft {
  title: string;
  contentMarkdown: string;
  timelineEntries: TimelineEntry[];
  reviewQuestions: ReviewQuestion[];
  /** Normalized lowercase concept tags extracted alongside the note (piggybacked in the same synthesis pass). */
  concepts?: string[];
  /** Active-recall quiz cards generated alongside the note in the same pass. */
  quiz?: QuizQuestionDraft[];
  /** BCP-47 language code the note was written in (e.g. "en-IN"). */
  language?: string;
  /** Which Sarvam surface produced the note, or null when it was not translated/synthesized by Sarvam. */
  translationSource?: TranslationSource | null;
}

export interface NoteSynthesizerAdapter {
  readonly provider: string;
  synthesize(input: NoteSynthesizerInput): Promise<GeneratedNoteDraft>;
}

/* -------------------------------------------------------------------------- */
/* Markdown translation                                                       */
/* -------------------------------------------------------------------------- */

export type TranslatorPreferredModel = 'mayura' | 'sarvam-translate' | 'auto';

export interface TranslatorInput {
  markdown: string;
  sourceLanguageCode: string;
  targetLanguageCode: string;
  preferredModel?: TranslatorPreferredModel;
}

export interface TranslatorResult {
  markdown: string;
  provider: 'mayura' | 'sarvam-translate' | 'mock-translator';
  model: string;
}

export interface TranslatorAdapter {
  readonly provider: string;
  translateMarkdown(input: TranslatorInput): Promise<TranslatorResult>;
}

/* -------------------------------------------------------------------------- */
/* Registry                                                                   */
/* -------------------------------------------------------------------------- */

export interface AdapterRegistry {
  transcriber: TranscriberAdapter;
  momentFilter: MomentFilterAdapter;
  vision: VisionAdapter;
  synthesizer: NoteSynthesizerAdapter;
  translator: TranslatorAdapter;
}
