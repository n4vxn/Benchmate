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

const AUDIOBOOK_NARRATION_PROMPT = `You write warm, natural, single-speaker audiobook narrations based strictly on the provided lecture notes.
Rules:
- Open with a calm, welcoming 1-sentence introduction naming the lecture topic and setting context (like a thoughtful narrator starting a chapter).
- Write for the EAR, not the page: NEVER read Markdown headings like "Overview", "Key Takeaways", "Core Formulas", or "Summary", and NEVER read bullet points, colons, or symbols mechanically.
- Turn every concept, formula, and example into smooth, flowing spoken prose with natural transitions between ideas.
- Keep it concise and engaging (~180 to 260 words) so it plays cleanly in about 60 to 90 seconds.
- Output ONLY the spoken narration script in the requested language. No headings, no markdown, no stage directions, no emojis.`;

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
