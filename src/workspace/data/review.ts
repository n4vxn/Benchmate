/**
 * Global review queue: quiz-style review items collected across the library
 * (or from a single session). Purely local — reads IndexedDB and derives
 * answers from real kept transcript speech / timeline takeaways.
 */

import { flattenLibrary, loadSessionBundle, loadVisibleLibrary } from './sessionLoader';
import { collapseWhitespace, stripInlineMarkdownLite } from './text';
import type { ReviewItem } from './types';

function sessionTimeValue(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function timestampSortKey(timestamp: number | null): number {
  return typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : Number.POSITIVE_INFINITY;
}

/**
 * Quiz-style review items across the whole library (or one session), ordered
 * by session updatedAt (newest first) then question timestamp (ascending).
 * Sessions without usable quiz cards are skipped.
 */
export async function loadReviewItems(sessionId?: string): Promise<ReviewItem[]> {
  const data = await loadVisibleLibrary();
  const entries = flattenLibrary(data);
  const wanted = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : null;
  const candidates = wanted === null ? entries : entries.filter((entry) => entry.item.id === wanted);
  if (candidates.length === 0) return [];

  const loaded = await Promise.all(
    candidates.map(async (entry) => {
      try {
        return { entry, bundle: await loadSessionBundle(entry.item.id) };
      } catch {
        return { entry, bundle: null };
      }
    }),
  );

  const rows: Array<{ item: ReviewItem; updatedAt: string }> = [];
  for (const { entry, bundle } of loaded) {
    if (!bundle) continue;
    const playlistTitle = entry.playlistTitle ?? bundle.playlist?.title ?? null;
    for (const quiz of bundle.quiz) {
      const question = collapseWhitespace(stripInlineMarkdownLite(quiz.question));
      if (!question || !quiz.answer.trim()) continue;
      rows.push({
        item: {
          id: quiz.id,
          sessionId: bundle.session.id,
          sessionTitle: bundle.session.title || entry.item.title,
          playlistTitle,
          question,
          answer: quiz.answer,
          timestamp: quiz.timestampSec,
        },
        updatedAt: bundle.session.updatedAt,
      });
    }
  }

  rows.sort(
    (a, b) =>
      sessionTimeValue(b.updatedAt) - sessionTimeValue(a.updatedAt) ||
      timestampSortKey(a.item.timestamp) - timestampSortKey(b.item.timestamp) ||
      a.item.id.localeCompare(b.item.id),
  );
  return rows.map((row) => row.item);
}
