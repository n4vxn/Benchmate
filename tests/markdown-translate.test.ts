import { describe, expect, it } from 'vitest';

import {
  CODE_PLACEHOLDER_REGEX,
  findPlaceholderRanges,
  makeCodePlaceholder,
  maskMarkdownCode,
  MAYURA_LANGUAGE_CODES,
  resolveTranslateModel,
  SARVAM_TRANSLATE_EXTENDED_LANGUAGE_CODES,
  splitMarkdownForTranslation,
} from '../src/adapters/markdown-translate';
import {
  createSarvamTranslator,
  SarvamApiError,
  SarvamTranslator,
} from '../src/adapters';

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function restore(masked: string, tokens: Array<{ token: string; original: string }>): string {
  let out = masked;
  for (const entry of tokens) out = out.split(entry.token).join(entry.original);
  return out;
}

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function makeTranslatorFetch(responder?: (body: Record<string, unknown>, index: number) => unknown) {
  const calls: CapturedRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[key.toLowerCase()] = value;
    }
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ url, method: init?.method ?? 'GET', headers, body });
    const index = calls.length - 1;
    const payload = responder ? responder(body, index) : { translated_text: body.input };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/* -------------------------------------------------------------------------- */
/* Masking                                                                    */
/* -------------------------------------------------------------------------- */

describe('maskMarkdownCode', () => {
  it('masks fenced code blocks (with language and inner backticks) and inline code, then restores verbatim', () => {
    const markdown = [
      '# Title',
      '',
      'Use `const x = 1;` inside the loop and also ``a ` b`` here.',
      '',
      '```ts',
      'const greet = (name: string) => {',
      '  return `Hello ${name}`;',
      '};',
      '```',
      '',
      'Trailing paragraph with `inline()` code.',
    ].join('\n');

    const { masked, tokens } = maskMarkdownCode(markdown);
    expect(tokens).toHaveLength(4);
    expect(tokens.map((entry) => entry.token)).toEqual([
      'ANXCODE0XNA',
      'ANXCODE1XNA',
      'ANXCODE2XNA',
      'ANXCODE3XNA',
    ]);
    expect(tokens[0].original).toBe('`const x = 1;`');
    expect(tokens[1].original).toBe('``a ` b``');
    expect(tokens[2].original).toContain('```ts\nconst greet');
    expect(tokens[2].original.endsWith('```')).toBe(true);
    expect(tokens[3].original).toBe('`inline()`');

    // Code is completely hidden from the translator.
    expect(masked).not.toContain('const greet');
    expect(masked).not.toContain('`');
    expect(masked).not.toContain('${name}');
    // Prose and line structure survive.
    expect(masked).toContain('# Title\n\nUse ANXCODE0XNA inside the loop and also ANXCODE1XNA here.');
    expect(masked).toContain('\n\nANXCODE2XNA\n\nTrailing paragraph with ANXCODE3XNA code.');

    // Restoring placeholders reproduces the original document byte-for-byte.
    expect(restore(masked, tokens)).toBe(markdown);
  });

  it('keeps tilde fences and supports fences longer than three backticks containing inner fences', () => {
    const tilde = '~~~python\nprint("hi")\n~~~\nafter';
    const tildeResult = maskMarkdownCode(tilde);
    expect(tildeResult.tokens).toHaveLength(1);
    expect(tildeResult.tokens[0].original).toBe('~~~python\nprint("hi")\n~~~');
    expect(tildeResult.masked).toBe('ANXCODE0XNA\nafter');
    expect(restore(tildeResult.masked, tildeResult.tokens)).toBe(tilde);

    const nested = '````md\nExample:\n```js\nx()\n```\nDone\n````\noutside';
    const nestedResult = maskMarkdownCode(nested);
    expect(nestedResult.tokens).toHaveLength(1);
    expect(nestedResult.tokens[0].original).toContain('```js');
    expect(nestedResult.masked).toBe('ANXCODE0XNA\noutside');
    expect(restore(nestedResult.masked, nestedResult.tokens)).toBe(nested);
  });

  it('treats an unmatched single backtick as plain text and does not break later spans', () => {
    const markdown = 'A stray ` here, then *emphasis*.\nAnd `real code` after.';
    const { masked, tokens } = maskMarkdownCode(markdown);
    expect(tokens).toHaveLength(1);
    expect(tokens[0].original).toBe('`real code`');
    expect(masked).toBe('A stray ` here, then *emphasis*.\nAnd ANXCODE0XNA after.');
    expect(restore(masked, tokens)).toBe(markdown);

    const onlyStray = 'no code ` at all';
    expect(maskMarkdownCode(onlyStray)).toEqual({ masked: onlyStray, tokens: [] });
  });

  it('does not mask ordinary prose or markdown emphasis', () => {
    const markdown = 'Plain **bold** text with _italics_, a list:\n- one\n- two\n';
    const result = maskMarkdownCode(markdown);
    expect(result.tokens).toEqual([]);
    expect(result.masked).toBe(markdown);
    expect(maskMarkdownCode('')).toEqual({ masked: '', tokens: [] });
  });

  it('treats a triple-backtick inline span on one line as inline code, not an unclosed fence', () => {
    const markdown = 'Before ```inline triple``` after `more` end.';
    const result = maskMarkdownCode(markdown);
    expect(result.tokens.map((entry) => entry.original)).toEqual(['```inline triple```', '`more`']);
    expect(result.masked).toBe('Before ANXCODE0XNA after ANXCODE1XNA end.');
  });

  it('leaves an unclosed fence line as ordinary text', () => {
    const markdown = '```js\nconst a = 1;\n';
    const result = maskMarkdownCode(markdown);
    expect(result.masked).toBe(markdown);
  });
});

/* -------------------------------------------------------------------------- */
/* Chunking                                                                   */
/* -------------------------------------------------------------------------- */

describe('splitMarkdownForTranslation', () => {
  it('returns the input unchanged when it already fits, and [] for empty input', () => {
    expect(splitMarkdownForTranslation('short text', 100)).toEqual(['short text']);
    expect(splitMarkdownForTranslation('', 100)).toEqual([]);
  });

  it('prefers paragraph breaks, then newlines, then sentence boundaries, then spaces', () => {
    const paragraph = 'First paragraph.\n\nSecond paragraph that is here.';
    const chunks = splitMarkdownForTranslation(paragraph, 30);
    expect(chunks.every((chunk) => chunk.length <= 30)).toBe(true);
    expect(chunks[0]).toBe('First paragraph.\n\n');
    expect(chunks.join('')).toBe(paragraph);

    const lines = 'line one text\nline two text\nline three';
    const lineChunks = splitMarkdownForTranslation(lines, 20);
    expect(lineChunks[0]).toBe('line one text\n');
    expect(lineChunks.join('')).toBe(lines);

    const sentences = 'First sentence here. Second sentence follows after.';
    const sentenceChunks = splitMarkdownForTranslation(sentences, 30);
    expect(sentenceChunks[0]).toBe('First sentence here. ');
    expect(sentenceChunks.join('')).toBe(sentences);

    const words = 'alpha beta gamma delta epsilon zeta';
    const wordChunks = splitMarkdownForTranslation(words, 18);
    expect(wordChunks[0]).toBe('alpha beta gamma ');
    expect(wordChunks.every((chunk) => chunk.length <= 18)).toBe(true);
    expect(wordChunks.join('')).toBe(words);
  });

  it('hard-splits a single word longer than the limit without losing characters', () => {
    const long = 'a'.repeat(250);
    const chunks = splitMarkdownForTranslation(long, 100);
    expect(chunks.map((chunk) => chunk.length)).toEqual([100, 100, 50]);
    expect(chunks.join('')).toBe(long);
  });

  it('never splits inside a placeholder, even when the limit lands in the middle of one', () => {
    const token = makeCodePlaceholder(0);
    const text = `aa ${token} bb ${makeCodePlaceholder(1)} cc`;
    for (let limit = token.length; limit <= text.length + 2; limit += 1) {
      const chunks = splitMarkdownForTranslation(text, limit);
      expect(chunks.length).toBeGreaterThan(0);
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(limit);
        expect(chunk.length).toBeGreaterThan(0);
        const complete = new Set(chunk.match(CODE_PLACEHOLDER_REGEX) ?? []);
        const stripped = chunk.replace(CODE_PLACEHOLDER_REGEX, '');
        expect(stripped).not.toContain('ANXCODE');
        expect(stripped).not.toContain('XNA');
        expect(complete.size).toBeGreaterThanOrEqual(0);
      }
      const recombined = chunks.join('');
      expect(recombined).toBe(text);
      expect(recombined.match(CODE_PLACEHOLDER_REGEX)).toEqual([token, makeCodePlaceholder(1)]);
    }
  });

  it('handles placeholders surrounded by spaces and punctuation under fuzzed limits', () => {
    const pieces: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      pieces.push(`word${i} `);
      if (i % 3 === 1) pieces.push(makeCodePlaceholder(i));
      if (i % 4 === 2) pieces.push('.\n');
      if (i % 5 === 4) pieces.push('\n\n');
      pieces.push(' ');
    }
    const masked = pieces.join('');
    // Placeholders for indices 10 and 11 are 12 chars long ("ANXCODE11XNA").
    for (const limit of [12, 13, 17, 23, 41, 64, 97, 150]) {
      const chunks = splitMarkdownForTranslation(masked, limit);
      expect(chunks.join('')).toBe(masked);
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(limit);
        expect(chunk.length).toBeGreaterThan(0);
        const stripped = chunk.replace(CODE_PLACEHOLDER_REGEX, '');
        expect(stripped).not.toMatch(/ANXCODE|XNA/);
      }
    }
  });

  it('keeps fenced code blocks intact as single placeholders and throws when one cannot fit', () => {
    const code = '```ts\n' + Array.from({ length: 20 }, (_, i) => `const line${i} = ${i};`).join('\n') + '\n```';
    const { masked } = maskMarkdownCode(`Intro paragraph.\n\n${code}\n\nOutro paragraph.`);
    const chunks = splitMarkdownForTranslation(masked, 100);
    expect(chunks.join('')).toBe(masked);
    expect(chunks.some((chunk) => chunk.includes('ANXCODE0XNA'))).toBe(true);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(100);
      expect(chunk.replace(CODE_PLACEHOLDER_REGEX, '')).not.toContain('ANXCODE');
    }

    const oversized = `${'x '.repeat(30)}\n${code}`;
    const maskedOversized = maskMarkdownCode(oversized).masked;
    // The 11-char fence placeholder fits in 50 chars, so the split succeeds around it…
    const fitted = splitMarkdownForTranslation(maskedOversized, 50);
    expect(fitted.join('')).toBe(maskedOversized);
    for (const chunk of fitted) {
      expect(chunk.length).toBeLessThanOrEqual(50);
      expect(chunk.replace(CODE_PLACEHOLDER_REGEX, '')).not.toContain('ANXCODE');
    }
    // …but a limit shorter than the placeholder itself can never be satisfied.
    expect(() => splitMarkdownForTranslation(maskedOversized, 10)).toThrow(/placeholder|code/i);
  });

  it('rejects invalid limits', () => {
    expect(() => splitMarkdownForTranslation('abc', 0)).toThrow(RangeError);
    expect(() => splitMarkdownForTranslation('abc', -5)).toThrow(RangeError);
    expect(() => splitMarkdownForTranslation('abc', Number.NaN)).toThrow(RangeError);
  });

  it('finds placeholder ranges that line up with the regex', () => {
    const text = `x${makeCodePlaceholder(0)}y${makeCodePlaceholder(12)}z`;
    const ranges = findPlaceholderRanges(text);
    expect(ranges).toEqual([
      { start: 1, end: 12 },
      { start: 13, end: 25 },
    ]);
    expect(text.slice(ranges[0].start, ranges[0].end)).toBe(makeCodePlaceholder(0));
    expect(text.slice(ranges[1].start, ranges[1].end)).toBe(makeCodePlaceholder(12));
  });
});

/* -------------------------------------------------------------------------- */
/* Model resolution                                                           */
/* -------------------------------------------------------------------------- */

describe('resolveTranslateModel', () => {
  it('routes the 11 Mayura languages to mayura:v1 with 1000 chars and modern-colloquial mode', () => {
    expect([...MAYURA_LANGUAGE_CODES]).toEqual([
      'en-IN', 'hi-IN', 'bn-IN', 'gu-IN', 'kn-IN', 'ml-IN', 'mr-IN', 'or-IN', 'pa-IN', 'ta-IN', 'te-IN',
    ]);
    for (const code of MAYURA_LANGUAGE_CODES) {
      expect(resolveTranslateModel(code)).toEqual({ model: 'mayura:v1', maxChars: 1000, mode: 'modern-colloquial' });
      expect(resolveTranslateModel(code, 'auto')).toEqual({ model: 'mayura:v1', maxChars: 1000, mode: 'modern-colloquial' });
    }
    // Case-insensitive matching.
    expect(resolveTranslateModel('HI-IN').model).toBe('mayura:v1');
  });

  it('routes extended and unknown languages/scripts to sarvam-translate:v1 with 2000 chars and formal mode', () => {
    expect([...SARVAM_TRANSLATE_EXTENDED_LANGUAGE_CODES]).toEqual([
      'as-IN', 'ur-IN', 'ne-IN', 'sa-IN', 'kok-IN', 'ks-IN', 'sd-IN', 'mai-IN', 'mni-IN', 'brx-IN', 'sat-IN', 'doi-IN',
    ]);
    for (const code of [...SARVAM_TRANSLATE_EXTENDED_LANGUAGE_CODES, 'fr-FR', 'ja-JP', '', 'xx-XX']) {
      expect(resolveTranslateModel(code)).toEqual({ model: 'sarvam-translate:v1', maxChars: 2000, mode: 'formal' });
    }
  });

  it('honours explicit preferredModel overrides', () => {
    expect(resolveTranslateModel('hi-IN', 'sarvam-translate')).toEqual({ model: 'sarvam-translate:v1', maxChars: 2000, mode: 'formal' });
    expect(resolveTranslateModel('as-IN', 'mayura')).toEqual({ model: 'mayura:v1', maxChars: 1000, mode: 'modern-colloquial' });
    expect(resolveTranslateModel('fr-FR', 'mayura').model).toBe('mayura:v1');
    expect(resolveTranslateModel('en-IN', 'sarvam-translate').model).toBe('sarvam-translate:v1');
  });
});

/* -------------------------------------------------------------------------- */
/* SarvamTranslator                                                           */
/* -------------------------------------------------------------------------- */

describe('SarvamTranslator', () => {
  it('masks code, translates only prose, restores code verbatim and reports model/provider', async () => {
    const { fetchImpl, calls } = makeTranslatorFetch((body) => ({
      request_id: 'req_1',
      translated_text: String(body.input).replace(/Overview/g, 'अवलोकन'),
      source_language_code: body.source_language_code,
      target_language_code: body.target_language_code,
    }));
    const translator = createSarvamTranslator({ apiKey: '  sk-test  ', fetchImpl });
    expect(translator).toBeInstanceOf(SarvamTranslator);
    expect(translator.provider).toBe('sarvam-translate');

    const markdown = [
      '# Overview',
      '',
      'Intro text with `inlineCode()` inside.',
      '',
      '```ts',
      'const x = 1; // Overview',
      '```',
      '',
      'Final Overview paragraph.',
    ].join('\n');

    const result = await translator.translateMarkdown({
      markdown,
      sourceLanguageCode: 'en-IN',
      targetLanguageCode: 'hi-IN',
    });

    // Mayura for hi-IN under auto.
    expect(result.provider).toBe('mayura');
    expect(result.model).toBe('mayura:v1');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.sarvam.ai/translate');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers['api-subscription-key']).toBe('sk-test');
    expect(calls[0].headers['content-type']).toBe('application/json');
    expect(calls[0].body).toMatchObject({
      source_language_code: 'en-IN',
      target_language_code: 'hi-IN',
      model: 'mayura:v1',
      mode: 'modern-colloquial',
    });
    const sentInput = String(calls[0].body.input);
    expect(sentInput.length).toBeLessThanOrEqual(1000);
    expect(sentInput).not.toContain('const x = 1');
    expect(sentInput).not.toContain('inlineCode');
    expect(sentInput).toContain('ANXCODE0XNA');
    expect(sentInput).toContain('ANXCODE1XNA');

    // Translated prose, original code untouched (including the word "Overview" inside the code fence).
    expect(result.markdown).toContain('# अवलोकन');
    expect(result.markdown).toContain('Final अवलोकन paragraph.');
    expect(result.markdown).toContain('`inlineCode()`');
    expect(result.markdown).toContain('```ts\nconst x = 1; // Overview\n```');
    expect(result.markdown).not.toContain('ANXCODE');
  });

  it('uses sarvam-translate:v1/formal/2000 for extended languages and preferredModel overrides', async () => {
    const { fetchImpl, calls } = makeTranslatorFetch();
    const translator = new SarvamTranslator({ apiKey: 'key', fetchImpl });

    const extended = await translator.translateMarkdown({
      markdown: 'Hello world',
      sourceLanguageCode: '',
      targetLanguageCode: 'as-IN',
    });
    expect(extended).toEqual({ markdown: 'Hello world', provider: 'sarvam-translate', model: 'sarvam-translate:v1' });
    expect(calls[0].body).toEqual({
      input: 'Hello world',
      source_language_code: 'auto',
      target_language_code: 'as-IN',
      model: 'sarvam-translate:v1',
      mode: 'formal',
    });

    const forcedMayura = await translator.translateMarkdown({
      markdown: 'Hello world',
      sourceLanguageCode: 'en-IN',
      targetLanguageCode: 'as-IN',
      preferredModel: 'mayura',
    });
    expect(forcedMayura.provider).toBe('mayura');
    expect(forcedMayura.model).toBe('mayura:v1');
    expect(calls[1].body.model).toBe('mayura:v1');
    expect(calls[1].body.mode).toBe('modern-colloquial');

    const forcedExtended = await translator.translateMarkdown({
      markdown: 'Hello world',
      sourceLanguageCode: 'en-IN',
      targetLanguageCode: 'hi-IN',
      preferredModel: 'sarvam-translate',
    });
    expect(forcedExtended.provider).toBe('sarvam-translate');
    expect(forcedExtended.model).toBe('sarvam-translate:v1');
    expect(calls[2].body.model).toBe('sarvam-translate:v1');
    expect(calls[2].body.mode).toBe('formal');
  });

  it('splits long documents so every request stays within the model limit (1000 for Mayura, 2000 for extended)', async () => {
    const sentence = 'This is a long lecture sentence about derivatives and limits. ';
    const doc = Array.from({ length: 60 }, () => sentence).join('');
    const markdown = `${doc}\n\n\`\`\`js\nconst keep = 1;\n\`\`\`\n\n${doc}`;
    expect(markdown.length).toBeGreaterThan(6500);

    const mayura = makeTranslatorFetch();
    const hiResult = await new SarvamTranslator({ apiKey: 'key', fetchImpl: mayura.fetchImpl }).translateMarkdown({
      markdown,
      sourceLanguageCode: 'en-IN',
      targetLanguageCode: 'hi-IN',
    });
    expect(mayura.calls.length).toBeGreaterThan(3);
    for (const call of mayura.calls) {
      expect(String(call.body.input).length).toBeLessThanOrEqual(1000);
      expect(call.body.model).toBe('mayura:v1');
      expect(call.body.mode).toBe('modern-colloquial');
      expect(call.body.target_language_code).toBe('hi-IN');
    }
    expect(hiResult.provider).toBe('mayura');
    expect(hiResult.markdown).toContain('```js\nconst keep = 1;\n```');
    expect(hiResult.markdown).not.toContain('ANXCODE');

    const extended = makeTranslatorFetch();
    const asResult = await new SarvamTranslator({ apiKey: 'key', fetchImpl: extended.fetchImpl }).translateMarkdown({
      markdown,
      sourceLanguageCode: 'en-IN',
      targetLanguageCode: 'as-IN',
    });
    expect(extended.calls.length).toBeGreaterThan(1);
    expect(extended.calls.length).toBeLessThan(mayura.calls.length);
    for (const call of extended.calls) {
      expect(String(call.body.input).length).toBeLessThanOrEqual(2000);
      expect(call.body.model).toBe('sarvam-translate:v1');
      expect(call.body.mode).toBe('formal');
    }
    expect(asResult.provider).toBe('sarvam-translate');
    expect(asResult.model).toBe('sarvam-translate:v1');
    expect(asResult.markdown).toContain('```js\nconst keep = 1;\n```');
  });

  it('returns empty markdown unchanged without any network call', async () => {
    const { fetchImpl, calls } = makeTranslatorFetch();
    const translator = new SarvamTranslator({ apiKey: 'key', fetchImpl });

    expect(await translator.translateMarkdown({ markdown: '', sourceLanguageCode: 'en-IN', targetLanguageCode: 'hi-IN' })).toEqual({
      markdown: '',
      provider: 'mayura',
      model: 'mayura:v1',
    });
    expect(
      await translator.translateMarkdown({ markdown: '', sourceLanguageCode: 'en-IN', targetLanguageCode: 'as-IN' }),
    ).toEqual({
      markdown: '',
      provider: 'sarvam-translate',
      model: 'sarvam-translate:v1',
    });
    expect(calls).toHaveLength(0);
  });

  it('throws when the translator drops or corrupts a code placeholder', async () => {
    const { fetchImpl } = makeTranslatorFetch(() => ({ translated_text: 'translated without the sentinel' }));
    const translator = new SarvamTranslator({ apiKey: 'key', fetchImpl });
    await expect(
      translator.translateMarkdown({
        markdown: 'Text with `code()` inside.',
        sourceLanguageCode: 'en-IN',
        targetLanguageCode: 'hi-IN',
      }),
    ).rejects.toThrow('Translation lost a masked code placeholder');
  });

  it('throws SarvamApiError for HTTP failures and network errors', async () => {
    const rateLimited = (async () =>
      new Response(JSON.stringify({ error: 'slow down' }), { status: 429 })) as typeof fetch;
    const translator = new SarvamTranslator({ apiKey: 'key', fetchImpl: rateLimited });
    await expect(
      translator.translateMarkdown({ markdown: 'hello', sourceLanguageCode: 'en-IN', targetLanguageCode: 'hi-IN' }),
    ).rejects.toMatchObject({ name: 'SarvamApiError', status: 429, retryable: true });

    const networkDown = (async () => {
      throw new TypeError('socket hang up');
    }) as typeof fetch;
    const offline = new SarvamTranslator({ apiKey: 'key', fetchImpl: networkDown });
    const error = await offline
      .translateMarkdown({ markdown: 'hello', sourceLanguageCode: 'en-IN', targetLanguageCode: 'hi-IN' })
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(SarvamApiError);
    expect(error).toMatchObject({ status: 0, retryable: true });
  });

  it('requires a non-empty API key and honours a custom baseUrl', async () => {
    expect(() => new SarvamTranslator({ apiKey: '   ' })).toThrow(/API key/i);
    const { fetchImpl, calls } = makeTranslatorFetch();
    await new SarvamTranslator({ apiKey: 'key', baseUrl: 'https://example.test/', fetchImpl }).translateMarkdown({
      markdown: 'hi',
      sourceLanguageCode: 'en-IN',
      targetLanguageCode: 'hi-IN',
    });
    expect(calls[0].url).toBe('https://example.test/translate');
  });
});
