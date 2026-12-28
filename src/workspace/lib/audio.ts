/**
 * Client-side audio helpers for Benchmate:
 * - Audio Notes (Sarvam Bulbul v3 TTS)
 * - 2-Voice Podcast Recap (Sarvam-105B dialogue + Bulbul v3 `aditya` & `ritu`)
 * - Audio Flashcard Drill (sequential Q → pause → A playback)
 * - Voice Q&A recording + Saaras v4 transcription
 */

import {
  SarvamPodcastGenerator,
  SarvamTranscriber,
  SarvamTts,
  bearerJsonHeaders,
  resolveSarvamConfig,
  resolveSarvamRuntimeConfig,
  resolveTtsLanguageCode,
  sarvamFetchJson,
  type PodcastTurn,
} from '../../adapters/sarvam';
import {
  SARVAM_CHAT_PATH,
  SARVAM_NOTE_MODEL,
  extractAssistantContent,
} from '../../adapters/sarvam/sarvam-note-synthesizer';
import { loadSettings } from '../../shared/settings';

export interface GeneratedAudioTrack {
  url: string;
  provider: 'bulbul:v3';
  languageCode: string;
  dispose: () => void;
}

export interface GeneratedPodcastTrack {
  title: string;
  script: PodcastTurn[];
  url: string;
  provider: 'sarvam-podcast';
  languageCode: string;
  dispose: () => void;
}

async function getApiKey(): Promise<string> {
  try {
    const settings = await loadSettings();
    return (settings.apiKey ?? '').trim();
  } catch {
    return '';
  }
}

const AUDIOBOOK_NARRATION_PROMPT = `You are a friendly human narrator recording a casual, engaging spoken audiobook chapter based strictly on the provided lecture notes.
Rules:
- NEVER read the raw video title (video titles often contain pipes, hashtags, channel names, or clickbait). Instead, distill it into a short, natural 2 to 5 word topic name when opening.
- Start with a warm, conversational 1-sentence intro (like a real person settling in to explain a topic to a friend).
- Talk like a HUMAN, NOT a textbook or summary reader:
  - Use natural spoken connectors and light fillers ("So first up,", "Now here's the key idea,", "Basically,", "In plain terms,", "And that brings us to,").
  - NEVER say a term followed by a rigid definition like "Kinetic energy: the energy of...". Instead say "The first thing to know is kinetic energy. Simply put, it's...".
  - NEVER read Markdown headings, bullet points, pipes, emojis, or stage directions.
- Vary sentence length so it breathes naturally when read aloud.
- Keep it concise (~180 to 250 words, about 60 to 90 seconds).
- Output ONLY the spoken script in the requested language.`;

function stripMarkdownForSpeech(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[*_`~>]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\n{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Rewrites structured lecture notes into a flowing, single-speaker audiobook
 * narration script via Sarvam-105B. Falls back to cleaned plain text on error.
 */
export async function generateNarrationScript(
  title: string,
  noteMarkdown: string,
  languageCode: string,
  fallbackIntro: string,
): Promise<string> {
  const apiKey = await getApiKey();
  const config = resolveSarvamConfig(resolveSarvamRuntimeConfig(apiKey));
  const lang = resolveTtsLanguageCode(languageCode);

  try {
    const response = await sarvamFetchJson<Record<string, unknown>>(
      config,
      `${config.baseUrl}${SARVAM_CHAT_PATH}`,
      {
        method: 'POST',
        headers: bearerJsonHeaders(config.apiKey),
        body: JSON.stringify({
          model: SARVAM_NOTE_MODEL,
          reasoning_effort: 'low',
          temperature: 0.5,
          max_tokens: 1500,
          messages: [
            { role: 'system', content: AUDIOBOOK_NARRATION_PROMPT },
            {
              role: 'user',
              content: `Target language code: ${lang}\nLecture title: ${title}\n\nLecture notes:\n${noteMarkdown.slice(0, 12_000)}`,
            },
          ],
        }),
      },
      'Audio narration script',
    );
    const script = extractAssistantContent(response).trim();
    if (script.length >= 40) {
      return script;
    }
  } catch {
    // Fall back to stripped plain text so audio generation never blocks on script rewrite.
  }

  const cleaned = stripMarkdownForSpeech(noteMarkdown);
  return `${fallbackIntro} ${cleaned}`.slice(0, 3400);
}

/**
 * Generates a playable audio track for a study note or chat message through
 * Sarvam Bulbul v3. Throws a readable error when the service is unavailable.
 */
export async function generateSpeechTrack(
  rawText: string,
  languageCode?: string,
  speaker?: string,
): Promise<GeneratedAudioTrack> {
  const apiKey = await getApiKey();
  const lang = resolveTtsLanguageCode(languageCode);

  const tts = new SarvamTts(resolveSarvamRuntimeConfig(apiKey));
  const result = await tts.synthesize(rawText, {
    languageCode: lang,
    speaker,
  });
  const url = URL.createObjectURL(result.blob);
  return {
    url,
    provider: 'bulbul:v3',
    languageCode: result.languageCode,
    dispose: () => URL.revokeObjectURL(url),
  };
}

/**
 * Generates a 2-voice study podcast recap from a lecture note through
 * Sarvam-105B + Bulbul v3. Throws a readable error when the service is unavailable.
 */
export async function generatePodcastRecap(
  title: string,
  noteMarkdown: string,
  languageCode?: string,
): Promise<GeneratedPodcastTrack> {
  const apiKey = await getApiKey();
  const lang = resolveTtsLanguageCode(languageCode);

  const generator = new SarvamPodcastGenerator(resolveSarvamRuntimeConfig(apiKey));
  const result = await generator.generate(title, noteMarkdown, lang);
  const url = URL.createObjectURL(result.blob);
  return {
    title: result.title,
    script: result.script,
    url,
    provider: 'sarvam-podcast',
    languageCode: result.languageCode,
    dispose: () => URL.revokeObjectURL(url),
  };
}

/**
 * Transcribes a recorded voice question via Saaras v4 when an API key is set.
 * Throws a readable error when no key is available.
 */
export async function transcribeVoiceQuestion(blob: Blob, durationSec: number): Promise<string> {
  const apiKey = await getApiKey();
  const transcriber = new SarvamTranscriber(resolveSarvamRuntimeConfig(apiKey));
  const now = new Date().toISOString();
  const safeDuration = Math.max(0.5, Math.min(28, durationSec || 5));

  const result = await transcriber.transcribe({
    chunks: [
      {
        id: `voice_q_${Date.now()}`,
        sessionId: 'voice-query',
        runId: 'voice',
        seq: 0,
        startTime: 0,
        endTime: safeDuration,
        blob,
        mimeType: blob.type || 'audio/webm',
        byteSize: blob.size,
        createdAt: now,
      },
    ],
    keyterms: [],
    metadata: {
      videoId: 'voice-query',
      title: 'Voice question',
      channel: 'Benchmate',
      url: '',
      duration: safeDuration,
      playlistId: null,
      playlistTitle: null,
      playlistIndex: null,
      description: '',
      chapters: [],
      source: 'unknown',
    },
    session: {
      id: 'voice-query',
      videoId: 'voice-query',
      playlistId: null,
      playlistIndex: null,
      title: 'Voice question',
      channel: 'Benchmate',
      url: '',
      duration: safeDuration,
      status: 'buffering',
      watchedRanges: [],
      totalBufferedSeconds: safeDuration,
      description: '',
      chapters: [],
      createdAt: now,
      updatedAt: now,
      transcriptMode: 'codemix',
      inputLanguageOverride: 'auto',
      noteLanguage: 'en-IN',
    },
  });

  return result.segments.map((s) => s.text.trim()).filter(Boolean).join(' ').trim();
}
