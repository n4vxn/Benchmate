import { describe, expect, it, vi } from 'vitest';
import {
  SarvamChatResponder,
  SarvamEmbeddings,
  SarvamPodcastGenerator,
  SarvamTts,
  buildLocalPodcastScript,
  concatWavBuffers,
  cosineSimilarity,
  formatEmbeddingInput,
  parsePodcastScript,
  prepareTextForSpeech,
  resolveTtsLanguageCode,
  splitTextForTts,
} from '../src/adapters/sarvam';

const API_KEY = 'test-sarvam-key';

function makeFakeWav(pcmSamples: readonly number[], sampleRate = 22050): Uint8Array {
  const dataSize = pcmSamples.length * 2;
  const buffer = new Uint8Array(44 + dataSize);
  const view = new DataView(buffer.buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) buffer[offset + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  pcmSamples.forEach((sample, i) => view.setInt16(44 + i * 2, sample, true));
  return buffer;
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

describe('SarvamEmbeddings (embeddinggemma-2)', () => {
  it('formats inputs with EmbeddingGemma 2 task prefixes', () => {
    expect(formatEmbeddingInput('hello world', 'document', 'Lecture 1')).toBe('title: Lecture 1 | text: hello world');
    expect(formatEmbeddingInput('hello world', 'document')).toBe('title: none | text: hello world');
    expect(formatEmbeddingInput('what is entropy', 'query')).toBe('task: search result | query: what is entropy');
    expect(formatEmbeddingInput('compare x and y', 'similarity')).toBe('task: sentence similarity | query: compare x and y');
  });

  it('computes cosine similarity safely', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([], [])).toBe(0);
  });

  it('calls /v2/embeddings with Bearer auth and embeddinggemma-2', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string; input: string[] };
      expect(body.model).toBe('embeddinggemma-2');
      expect(body.input[0]).toBe('title: OS Lecture | text: Virtual memory maps pages.');
      expect(init?.headers).toMatchObject({
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      });
      return new Response(
        JSON.stringify({
          data: [{ index: 0, embedding: [0.6, 0.8] }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const embedder = new SarvamEmbeddings({ apiKey: API_KEY, fetchImpl });
    const vectors = await embedder.embed(['Virtual memory maps pages.'], 'document', ['OS Lecture']);
    expect(vectors).toEqual([[0.6, 0.8]]);
  });
});

describe('SarvamTts (bulbul:v3)', () => {
  it('strips markdown and splits long speech text cleanly', () => {
    expect(prepareTextForSpeech('## Overview\n**Bold** `code` [01:23]')).toBe('Overview Bold code');
    const long = `${'Sentence one explains the idea. '.repeat(20)}`;
    const chunks = splitTextForTts(long, 120);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 120)).toBe(true);
  });

  it('resolves language codes and concatenates WAV buffers', () => {
    expect(resolveTtsLanguageCode('hi')).toBe('hi-IN');
    expect(resolveTtsLanguageCode('ta-IN')).toBe('ta-IN');
    expect(resolveTtsLanguageCode('xx-ZZ')).toBe('en-IN');

    const w1 = makeFakeWav([100, 200]);
    const w2 = makeFakeWav([300, 400]);
    const joined = concatWavBuffers([w1, w2], 0);
    const view = new DataView(joined.buffer, joined.byteOffset, joined.byteLength);
    expect(view.getUint32(40, true)).toBe(8);
  });

  it('calls /text-to-speech with subscription key and bulbul:v3', async () => {
    const wavB64 = bytesToBase64(makeFakeWav([1, 2, 3, 4]));
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.model).toBe('bulbul:v3');
      expect(body.speaker).toBe('shubh');
      expect(body.target_language_code).toBe('hi-IN');
      expect(init?.headers).toMatchObject({
        'api-subscription-key': API_KEY,
      });
      return new Response(JSON.stringify({ audios: [wavB64] }), { status: 200 });
    }) as unknown as typeof fetch;

    const tts = new SarvamTts({ apiKey: API_KEY, fetchImpl });
    const res = await tts.synthesize('Namaste students!', { languageCode: 'hi-IN' });
    expect(res.wavBytes.length).toBeGreaterThan(44);
    expect(res.blob.type).toBe('audio/wav');
  });
});

describe('SarvamPodcastGenerator & SarvamChatResponder', () => {
  it('parses podcast JSON scripts and provides offline fallback', () => {
    const parsed = parsePodcastScript(
      '```json\n{"title":"WiFi Recap","turns":[{"speaker":"tutor","text":"WiFi uses radio waves."},{"speaker":"learner","text":"Like FM radio?"}]}\n```',
      'WiFi',
    );
    expect(parsed.title).toBe('WiFi Recap');
    expect(parsed.turns).toHaveLength(2);
    expect(parsed.turns[0]?.voice).toBe('aditya');
    expect(parsed.turns[1]?.voice).toBe('ritu');

    const local = buildLocalPodcastScript('WiFi', '- WiFi sends data over 2.4 GHz and 5 GHz radio bands cleanly.');
    expect(local.turns.length).toBeGreaterThanOrEqual(3);
  });

  it('generates a two-voice podcast WAV and grounded RAG chat answer', async () => {
    const wavB64 = bytesToBase64(makeFakeWav([10, 20]));
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.endsWith('/v2/chat/completions')) {
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: JSON.stringify({
                  title: 'Quick Recap',
                  turns: [
                    { speaker: 'tutor', text: 'Caching stores frequent results.' },
                    { speaker: 'learner', text: 'So repeated reads stay fast?' },
                  ],
                }),
              },
            }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ audios: [wavB64] }), { status: 200 });
    }) as unknown as typeof fetch;

    const podcast = await new SarvamPodcastGenerator({ apiKey: API_KEY, fetchImpl }).generate(
      'Caching',
      'Caching keeps hot data close.',
      'en-IN',
    );
    expect(podcast.script).toHaveLength(2);
    expect(podcast.blob.type).toBe('audio/wav');

    const chatFetch = vi.fn(async () => new Response(
      JSON.stringify({ choices: [{ message: { content: 'Caching avoids recomputation [01:10].' } }] }),
      { status: 200 },
    )) as unknown as typeof fetch;
    const answer = await new SarvamChatResponder({ apiKey: API_KEY, fetchImpl: chatFetch }).answer(
      'Why cache?',
      [{ sessionTitle: 'Caching', timestampLabel: '01:10', text: 'Avoid recomputation.', score: 0.9 }],
    );
    expect(answer).toContain('01:10');
  });
});
