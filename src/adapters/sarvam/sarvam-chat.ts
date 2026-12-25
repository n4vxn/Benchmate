/**
 * Grounded RAG chat responder using Sarvam-105B (`/v2/chat/completions`).
 *
 * Receives top chunks retrieved by EmbeddingGemma 2 and produces a concise,
 * friendly, grounded answer citing timestamps like `[01:24]`.
 */

import {
  bearerJsonHeaders,
  resolveSarvamConfig,
  sarvamFetchJson,
  type ResolvedSarvamConfig,
  type SarvamConfig,
} from './config';
import {
  SARVAM_CHAT_PATH,
  SARVAM_NOTE_MODEL,
  extractAssistantContent,
} from './sarvam-note-synthesizer';

export interface RetrievedExcerpt {
  sessionTitle: string;
  timestampLabel: string;
  text: string;
  score: number;
}

const RAG_SYSTEM_PROMPT = `You are Benchmate, a calm, concise study companion that listens along with lectures.
Answer the learner's question using ONLY the provided lecture excerpts.
- Format your reply in clean Markdown (short paragraphs, concise bullet points, and **bold** for key terms). Do not wrap the response in code fences or JSON.
- Cite timestamps inline like [02:15] when referencing a specific moment.
- If the excerpts don't cover the question, say so honestly in one sentence.
- Keep answers crisp (2-5 short sentences or tight bullets). Reply in the same language as the learner's question.`;

export class SarvamChatResponder {
  private readonly config: ResolvedSarvamConfig;

  constructor(config: SarvamConfig | ResolvedSarvamConfig) {
    this.config = 'fetchImpl' in config && 'baseUrl' in config && 'pollIntervalMs' in config
      ? (config as ResolvedSarvamConfig)
      : resolveSarvamConfig(config);
  }

  async answer(question: string, excerpts: readonly RetrievedExcerpt[], scopeLabel = 'lecture'): Promise<string> {
    const context = excerpts
      .slice(0, 6)
      .map(
        (ex, i) =>
          `[${i + 1}] ${ex.sessionTitle} (${ex.timestampLabel}): ${ex.text.replace(/\s+/g, ' ').trim().slice(0, 650)}`,
      )
      .join('\n\n');

    const response = await sarvamFetchJson<unknown>(
      this.config,
      SARVAM_CHAT_PATH,
      {
        method: 'POST',
        headers: bearerJsonHeaders(this.config.apiKey),
        body: JSON.stringify({
          model: SARVAM_NOTE_MODEL,
          reasoning_effort: 'none',
          temperature: 0.3,
          max_tokens: 2048,
          messages: [
            { role: 'system', content: RAG_SYSTEM_PROMPT },
            {
              role: 'user',
              content: `Scope: ${scopeLabel}\nQuestion: ${question}\n\nLecture excerpts:\n${context}`,
            },
          ],
        }),
      },
      'Sarvam Chat',
    );

    return extractAssistantContent(response).trim();
  }
}

export function createSarvamChatResponder(config: SarvamConfig): SarvamChatResponder {
  return new SarvamChatResponder(config);
}
