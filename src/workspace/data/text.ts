/**
 * Pure text helpers shared by the workspace data layer (note parsing, quiz
 * answers, local chat stub and demo seeding).
 *
 * No DOM, no chrome APIs, no network: safe in the extension workspace page,
 * the service worker and vitest (node).
 */

/** Normalises CRLF / CR line endings to `\n`. Non-strings become ''. */
export function normalizeNewlines(value: string): string {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : '';
}

/**
 * Strips lightweight inline markdown from a single line of text:
 * bold/italic/code/strikethrough markers, images and links (keeps the label).
 * Underscores inside identifiers (snake_case) are preserved.
 */
export function stripInlineMarkdownLite(input: string): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/\*\*([\s\S]*?)\*\*/g, '$1')
    .replace(/__([\s\S]*?)__/g, '$1')
    .replace(/~~([\s\S]*?)~~/g, '$1')
    .replace(/(^|[^\w*])\*(\S[^*\n]*?)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w_])_(\S[^_\n]*?)_(?!\w)/g, '$1$2')
    .replace(/[*`~]+/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** Collapses all whitespace to single spaces and trims. */
export function collapseWhitespace(input: string): string {
  return typeof input === 'string' ? input.replace(/\s+/g, ' ').trim() : '';
}

/**
 * Removes leading filler / hesitation cues ("Um,", "You know,", "Basically,"
 * ...) and leading quote/bracket noise from a line of speech.
 */
const FILLER_PREFIX = /^(?:um+|uh+|erm+|ah+|you know|basically|anyway)\b[\s,.;:!?\-–—]*/i;

export function stripFillerPrefix(input: string): string {
  if (typeof input !== 'string') return '';
  let text = input.replace(/^[\s"'“”‘’()[\]{}]+/, '');
  let previous = '';
  while (text !== previous) {
    previous = text;
    text = text.replace(FILLER_PREFIX, '').replace(/^[\s"'“”‘’()[\]{}]+/, '');
  }
  return text.trim();
}

/**
 * Word-boundary truncation. The returned string never exceeds `maxLength`
 * characters; truncated text ends with an ASCII ellipsis.
 */
export function clipText(input: string, maxLength: number): string {
  const clean = collapseWhitespace(input);
  const budget = Number.isFinite(maxLength) ? Math.floor(maxLength) : 0;
  if (budget <= 0) return '';
  if (clean.length <= budget) return clean;
  if (budget <= 3) return clean.slice(0, budget);
  const slice = clean.slice(0, budget - 3);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(budget * 0.6) ? slice.slice(0, lastSpace) : slice;
  const trimmed = cut.replace(/[\s,;:.\-–—]+$/, '');
  return `${trimmed || cut}...`;
}

/** URL/id-friendly slug ("Key Takeaways" -> "key-takeaways"). */
export function slugify(input: string): string {
  if (typeof input !== 'string') return '';
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}
