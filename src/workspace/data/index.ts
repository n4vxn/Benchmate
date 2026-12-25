/**
 * Public barrel for the workspace data layer.
 *
 * Everything exported here is browser/Node safe (no chrome.* APIs) and works
 * in the extension workspace page as well as in vitest + fake-indexeddb.
 */

export * from './types';

export {
  answerForQuestion,
  buildConciseSummary,
  extractKeyTakeaways,
  loadRecentSessions,
  loadSessionBundle,
  loadVisibleLibrary,
  parseNoteSections,
} from './sessionLoader';

export { answerLibraryQuestion, answerSessionQuestion } from './chat';
export type { ChatAnswer } from './chat';

export {
  answerLibraryQuestionSmart,
  answerSessionQuestionSmart,
  computeSemanticRelatedSessions,
  ensureSessionEmbeddings,
  type EmbeddingRecord,
  type SemanticChatResult,
} from './semantic';

export { loadReviewItems } from './review';

export {
  graphFromLibrary,
  loadLibraryGraph,
  loadSessionGraph,
  type RelatedSessionDetail,
  type SessionGraphResult,
} from './graph';

export { generateMoreQuiz } from './quiz';

export { seedDemoLibrary } from './demoData';
