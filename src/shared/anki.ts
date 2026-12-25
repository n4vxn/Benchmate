/**
 * Anki TSV export for quiz cards: three tab-separated columns (Front, Back,
 * Tags) that Anki's "Notes in Plain Text" importer reads directly.
 */

export interface AnkiCardInput {
  question: string;
  answer?: string | null;
  status?: string | null;
  timestampSec?: number | null;
}

export interface AnkiExportOptions {
  sessionTitle?: string;
  concepts?: readonly string[];
}

/** Removes tabs/newlines and collapses whitespace so a field can never break the TSV grid. */
export function sanitizeTsvField(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\n]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** Normalizes text into a safe Anki tag (lowercase, words joined by underscores). */
export function sanitizeAnkiTag(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\u00c0-\uffff]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_{2,}/g, '_')
    .slice(0, 48);
}

/**
 * Builds `Front\tBack\tTags` rows for Anki. Each card's Front is the question
 * and Back is the answer; Tags combines the session title, its concepts and an
 * optional study-status tag (`status_new` / `status_got_it` / `status_review`).
 */
export function buildAnkiTsv(cards: readonly AnkiCardInput[], options: AnkiExportOptions = {}): string {
  const baseTags: string[] = [];
  const addTag = (tag: string): void => {
    if (tag && !baseTags.includes(tag)) baseTags.push(tag);
  };
  addTag(sanitizeAnkiTag(options.sessionTitle ?? ''));
  for (const concept of options.concepts ?? []) addTag(sanitizeAnkiTag(concept));

  const rows: string[] = [];
  for (const card of Array.isArray(cards) ? cards : []) {
    if (!card) continue;
    const front = sanitizeTsvField(card.question);
    if (!front) continue;
    const back = sanitizeTsvField(card.answer ?? '');
    const tags = [...baseTags];
    const statusTag = sanitizeAnkiTag(card.status ? `status_${card.status}` : '');
    if (statusTag && !tags.includes(statusTag)) tags.push(statusTag);
    rows.push([front, back, tags.join(' ')].join('\t'));
  }
  if (rows.length === 0) return '';
  return `${rows.join('\n')}\n`;
}

/** Safe `.tsv` filename derived from a session title. */
export function ankiFilename(title: string | undefined | null): string {
  const slug = sanitizeAnkiTag(title ?? '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/_/g, '-')
    .replace(/-{2,}/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '');
  return `${slug || 'ambient-notes'}-quiz.tsv`;
}
