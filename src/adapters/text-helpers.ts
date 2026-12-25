/**
 * Pure text helpers shared by the real Sarvam adapters and the workspace data
 * layer. Kept outside the mock adapter folder so production code never imports
 * from the test-only mock pipeline.
 */

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Collapses whitespace, strips control/zero-width/bidi characters and trims. */
export function cleanInline(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Removes markdown emphasis/code markers from free text so it cannot break headings. */
export function stripInlineMarkdown(text: string): string {
  return cleanInline(text)
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const LEADING_NOISE = /^[\s"'“”‘’()[\]{}]+/;
const FILLER_CUE_PATTERN = /^(?:um+|uh+|erm+|ah+|you know|basically|anyway)\b[\s,.;:!?\-–—]/i;

/** True when the text opens with a hesitation/discourse filler cue ("Um,", "You know," ...). */
export function startsWithFillerCue(text: string): boolean {
  const cleaned = cleanInline(text).replace(LEADING_NOISE, '');
  return FILLER_CUE_PATTERN.test(cleaned);
}

/** Removes a leading filler cue (if any) and leading quote/bracket noise. */
export function stripFillerCue(text: string): string {
  const cleaned = cleanInline(text);
  const withoutNoise = cleaned.replace(LEADING_NOISE, '');
  const match = FILLER_CUE_PATTERN.exec(withoutNoise);
  if (!match) return cleaned;
  return withoutNoise.slice(match[0].length).trim();
}

/**
 * Picks up to `max` items spread evenly across the list so the first, middle
 * and last items are represented. Never returns duplicates; never mutates input.
 */
export function sampleEvenly<T>(items: readonly T[], max: number): T[] {
  const limit = Math.max(0, Math.floor(finiteNumber(max, 0)));
  if (limit === 0 || items.length === 0) return [];
  if (items.length <= limit) return items.slice();
  if (limit === 1) return [items[0]];

  const lastIndex = items.length - 1;
  const result: T[] = [];
  let previous = -1;
  for (let i = 0; i < limit; i += 1) {
    const index = Math.round((i * lastIndex) / (limit - 1));
    if (index === previous) continue;
    previous = index;
    result.push(items[index]);
  }
  return result;
}

/**
 * Runs `worker` over `items` with at most `limit` concurrent calls while
 * preserving the input order in the returned array. Rejects on first failure.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const max = Math.max(1, Math.min(items.length, Math.floor(finiteNumber(limit, 1))));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failure: unknown = null;

  const run = async (): Promise<void> => {
    while (failure === null) {
      const index = nextIndex;
      if (index >= items.length) return;
      nextIndex += 1;
      try {
        results[index] = await worker(items[index]!, index);
      } catch (error) {
        failure = error;
        return;
      }
    }
  };

  const runners: Promise<void>[] = [];
  for (let i = 0; i < max; i += 1) runners.push(run());
  await Promise.all(runners);
  if (failure !== null) throw failure;
  return results;
}
