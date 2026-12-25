/**
 * Client-side audio helpers for Benchmate:
 * - Audio Notes (Sarvam Bulbul v3 TTS, with browser SpeechSynthesis fallback)
 * - 2-Voice Podcast Recap (Sarvam-105B dialogue + Bulbul v3 `aditya` & `ritu`)
 * - Audio Flashcard Drill (sequential Q → pause → A playback)
 * - Voice Q&A recording + Saaras v4 transcription
 */

import {
  SarvamPodcastGenerator,
  SarvamTranscriber,
  SarvamTts,
  buildLocalPodcastScript,
  prepareTextForSpeech,
  resolveTtsLanguageCode,
  type PodcastTurn,
} from '../../adapters/sarvam';
import { loadSettings } from '../../shared/settings';

export interface GeneratedAudioTrack {
  url: string;
  provider: 'bulbul:v3' | 'browser';
  languageCode: string;
  dispose: () => void;
}

export interface GeneratedPodcastTrack {
  title: string;
  script: PodcastTurn[];
  url: string | null;
  provider: 'sarvam-podcast' | 'browser';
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
 * Generates a playable audio track for a study note or chat message.
 * Uses Sarvam Bulbul v3 when an API key is configured; returns `{ url: null, provider: 'browser' }`
 * so callers can fall back to `speakWithBrowser()`.
 */
export async function generateSpeechTrack(
  rawText: string,
  languageCode?: string,
  speaker?: string,
): Promise<{ url: string | null; provider: 'bulbul:v3' | 'browser'; languageCode: string; dispose: () => void }> {
  const apiKey = await getApiKey();
  const lang = resolveTtsLanguageCode(languageCode);
  if (!apiKey) {
    return { url: null, provider: 'browser', languageCode: lang, dispose: () => {} };
  }

  const tts = new SarvamTts({ apiKey });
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
 * Generates a 2-voice study podcast recap from a lecture note.
 * Uses Sarvam-105B + Bulbul v3 when a key is saved, or returns a local script
 * for browser SpeechSynthesis preview in demo mode.
 */
export async function generatePodcastRecap(
  title: string,
  noteMarkdown: string,
  languageCode?: string,
): Promise<GeneratedPodcastTrack> {
  const apiKey = await getApiKey();
  const lang = resolveTtsLanguageCode(languageCode);
  if (!apiKey) {
    const local = buildLocalPodcastScript(title, noteMarkdown);
    return {
      title: local.title,
      script: local.turns,
      url: null,
      provider: 'browser',
      languageCode: lang,
      dispose: () => {},
    };
  }

  const generator = new SarvamPodcastGenerator({ apiKey });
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

/** Simple Web Speech API playback used in offline/no-key demo mode. */
export function speakWithBrowser(
  rawText: string,
  languageCode = 'en-IN',
  options?: { rate?: number; pitch?: number; onEnd?: () => void; onError?: () => void },
): () => void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    options?.onError?.();
    return () => {};
  }
  const clean = prepareTextForSpeech(rawText);
  if (!clean) {
    options?.onEnd?.();
    return () => {};
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.lang = resolveTtsLanguageCode(languageCode);
    utterance.rate = options?.rate ?? 1.0;
    utterance.pitch = options?.pitch ?? 1.0;
    utterance.onend = () => options?.onEnd?.();
    utterance.onerror = () => options?.onError?.();
    window.speechSynthesis.speak(utterance);
    return () => {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore teardown errors
      }
    };
  } catch {
    options?.onError?.();
    return () => {};
  }
}

export function stopBrowserSpeech(): void {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

/**
 * Transcribes a recorded voice question via Saaras v4 when an API key is set.
 * Throws a readable error when no key is available.
 */
export async function transcribeVoiceQuestion(blob: Blob, durationSec: number): Promise<string> {
  const apiKey = await getApiKey();
  if (!apiKey) {
    throw new Error('Add your Sarvam API key in Settings to transcribe voice questions with Saaras v4.');
  }

  const transcriber = new SarvamTranscriber({ apiKey });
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
