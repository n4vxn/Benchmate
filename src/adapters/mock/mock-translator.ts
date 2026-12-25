/**
 * MockTranslator — local no-op translator used by the mock adapter registry.
 * Returns the Markdown unchanged and never touches the network.
 */

import type { TranslatorAdapter, TranslatorInput, TranslatorResult } from '../types';

export const MOCK_TRANSLATOR_PROVIDER = 'mock-translator';

export class MockTranslator implements TranslatorAdapter {
  readonly provider: string = MOCK_TRANSLATOR_PROVIDER;

  async translateMarkdown(input: TranslatorInput): Promise<TranslatorResult> {
    await Promise.resolve();
    const markdown = typeof input?.markdown === 'string' ? input.markdown : '';
    return {
      markdown,
      provider: 'mock-translator',
      model: 'mock',
    };
  }
}

export function createMockTranslator(): MockTranslator {
  return new MockTranslator();
}
