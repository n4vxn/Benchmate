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
  resolveSarvamRuntimeConfig,
  resolveTtsLanguageCode,
  type PodcastTurn,
} from '../../adapters/sarvam';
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
