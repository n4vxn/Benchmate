import type { TranscriptSegment, VisionResult } from '../../adapters';
import type {
  AudioChunkSummary,
  FrameRecord,
  NoteRecord,
  PlaylistRecord,
  QuizCardRecord,
  ReviewQuestion,
  SessionRecord,
  TimelineEntry,
} from '../../shared/types';

/** One transcript line after merging the mock transcriber and moment filter. */
export interface TranscriptEntry {
  id: string;
  startTime: number;
  endTime: number;
  text: string;
  confidence: number;
  kept: boolean;
  skipReason?: string;
  importance: number;
  shouldCaptureFrame: boolean;
}

/** A markdown section parsed from the session's generated note. */
export interface NoteSection {
  id: string;
  title: string;
  level: number;
  /** Markdown body without the heading line itself. */
  markdown: string;
}

/** The note used by the UI: the latest saved note, or an unsaved generated preview. */
export interface NoteContent {
  /** Saved note record id; null for an ephemeral preview. */
  id: string | null;
  title: string;
  /** User-edited markdown when present, otherwise the generated markdown. */
  markdown: string;
  /** The user's markdown override for a saved note, or null when not edited. */
  userEditedMarkdown: string | null;
  timelineEntries: TimelineEntry[];
  reviewQuestions: ReviewQuestion[];
  frameIds: string[];
  generatedAt: string;
  source: 'saved' | 'preview';
  version: number | null;
  provider: string;
}

/** A captured frame paired with the mock VisionAdapter's OCR placeholder. */
export interface SlideCard {
  frame: FrameRecord;
  vision: VisionResult | null;
}

/** Legacy name for a persisted quiz card (kept as an alias for existing imports). */
export type QuizCard = QuizCardRecord;

/** Everything the Session View, global review and chat need for one session. */
export interface SessionBundle {
  session: SessionRecord;
  playlist: PlaylistRecord | null;
  chunks: AudioChunkSummary[];
  chunkCount: number;
  bufferedSeconds: number;
  /** Latest saved note from IndexedDB (null when no draft has been saved yet). */
  savedNote: NoteRecord | null;
  /** All saved note versions, newest first. */
  notes: NoteRecord[];
  /** Saved note or ephemeral generated preview (null when nothing can be generated). */
  note: NoteContent | null;
  isPreviewNote: boolean;
  sections: NoteSection[];
  /** Short overview + key takeaway bullets used by the Concise summary card. */
  summaryMarkdown: string;
  keyTakeaways: string[];
  quiz: QuizCardRecord[];
  transcript: TranscriptEntry[];
  transcriptSegments: TranscriptSegment[];
  keptCount: number;
  skippedCount: number;
  slides: SlideCard[];
  frames: FrameRecord[];
  totalDurationSeconds: number;
}

export interface ChatCitation {
  sessionId: string;
  sessionTitle: string;
  startTime: number | null;
  label: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  citations?: ChatCitation[];
  /** True while waiting for the local mock answer. */
  pending?: boolean;
}

export interface SessionChatProps {
  bundle: SessionBundle;
}

/** One review item across the library (or a single session). */
export interface ReviewItem {
  id: string;
  sessionId: string;
  sessionTitle: string;
  playlistTitle: string | null;
  question: string;
  answer: string;
  timestamp: number | null;
}

export interface SessionListItem {
  sessionId: string;
  title: string;
  channel: string;
  playlistTitle: string | null;
  noteVersion: number | null;
  chunkCount: number;
  bufferedSeconds: number;
  updatedAt: string;
}
