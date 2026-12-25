/**
 * Two-voice study podcast generator (Sarvam-105B script + Bulbul v3 voices).
 *
 * Turns a lecture note into a crisp 6-10 turn conversation between two hosts
 * (`shubh` as Tutor, `ritu` as Learner) and stitches their voices into one
 * playable WAV track.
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
  extractJsonObject,
  stripJsonCodeFence,
} from './sarvam-note-synthesizer';
import {
  BULBUL_V3_SPEAKERS,
  SARVAM_TTS_SAMPLE_RATE,
  SarvamTts,
  concatWavBuffers,
  resolveTtsLanguageCode,
} from './sarvam-tts';

export interface PodcastTurn {
  speaker: 'tutor' | 'learner';
  name: string;
  voice: string;
  text: string;
}

export interface PodcastRecapResult {
  title: string;
  script: PodcastTurn[];
  wavBytes: Uint8Array;
  blob: Blob;
  languageCode: string;
}

const PODCAST_SYSTEM_PROMPT = `You write short, engaging, natural 2-speaker study recap dialogues based strictly on the provided lecture notes.
Return ONLY valid JSON with this shape:
{
  "title": "Short recap title",
  "turns": [
    { "speaker": "tutor", "text": "1-2 short conversational sentences" },
    { "speaker": "learner", "text": "1-2 curious follow-up sentences" }
  ]
}
Rules:
- Exactly 6 to 8 turns alternating between "tutor" and "learner".
- Keep each turn concise (under 28 words) so the whole audio recap is ~45-60 seconds.
- Sound like two real friends/study partners, not a textbook. No markdown, no stage directions, no emojis.`;

export function parsePodcastScript(rawContent: string, fallbackTitle: string): { title: string; turns: PodcastTurn[] } {
  const cleaned = stripJsonCodeFence(rawContent);
  const candidate = extractJsonObject(cleaned) ?? cleaned;
  let parsed: Record<string, unknown> | null = null;
  try {
    const value = JSON.parse(candidate);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      parsed = value as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  const rawTurns = Array.isArray(parsed?.turns) ? parsed!.turns : [];
  const turns: PodcastTurn[] = [];
  for (const item of rawTurns) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const text = typeof obj.text === 'string' ? obj.text.replace(/\s+/g, ' ').trim() : '';
    if (!text) continue;
    const speaker: 'tutor' | 'learner' = obj.speaker === 'learner' ? 'learner' : 'tutor';
    turns.push({
      speaker,
      name: speaker === 'tutor' ? 'Aditya' : 'Ritu',
      voice: speaker === 'tutor' ? BULBUL_V3_SPEAKERS.tutor : BULBUL_V3_SPEAKERS.learner,
      text,
    });
  }

  const title = typeof parsed?.title === 'string' && parsed.title.trim()
    ? parsed.title.trim()
    : `${fallbackTitle} — Quick Recap`;
  return { title, turns };
}

/** Deterministic offline fallback script when Sarvam-105B is unavailable. */
export function buildLocalPodcastScript(title: string, noteMarkdown: string): { title: string; turns: PodcastTurn[] } {
  const bullets = noteMarkdown
    .replace(/^#{1,6}\s+/gm, '')
    .split('\n')
    .map((line) => line.replace(/^[-*+\d.)>\s]+/, '').replace(/[*_`]/g, '').trim())
    .filter((line) => line.length >= 25 && line.length <= 220)
    .slice(0, 4);

  const core = bullets.length > 0 ? bullets : [
    `${title} covered the core mental model and key takeaways you buffered.`,
    `Reviewing the quiz cards right after helps lock the main concepts into memory.`,
  ];

  const turns: PodcastTurn[] = [
    {
      speaker: 'learner',
      name: 'Ritu',
      voice: BULBUL_V3_SPEAKERS.learner,
      text: `Hey, give me the quick recap of ${title} before I move on.`,
    },
    {
      speaker: 'tutor',
      name: 'Aditya',
      voice: BULBUL_V3_SPEAKERS.tutor,
      text: `Sure. The biggest idea first: ${core[0]}`,
    },
  ];

  if (core[1]) {
    turns.push({
      speaker: 'learner',
      name: 'Ritu',
      voice: BULBUL_V3_SPEAKERS.learner,
      text: `Got it. What else stood out?`,
    });
    turns.push({
      speaker: 'tutor',
      name: 'Aditya',
      voice: BULBUL_V3_SPEAKERS.tutor,
      text: core[1],
    });
  }

  if (core[2]) {
    turns.push({
      speaker: 'learner',
      name: 'Ritu',
      voice: BULBUL_V3_SPEAKERS.learner,
      text: `And how should I think about applying that?`,
    });
    turns.push({
      speaker: 'tutor',
      name: 'Aditya',
      voice: BULBUL_V3_SPEAKERS.tutor,
      text: core[2],
    });
  }

  turns.push({
    speaker: 'learner',
    name: 'Ritu',
    voice: BULBUL_V3_SPEAKERS.learner,
    text: `That makes a lot more sense now. Ready for the quiz cards!`,
  });

  return { title: `${title} — Quick Recap`, turns };
}

export class SarvamPodcastGenerator {
  private readonly config: ResolvedSarvamConfig;
  private readonly tts: SarvamTts;

  constructor(config: SarvamConfig | ResolvedSarvamConfig) {
    this.config = 'fetchImpl' in config && 'baseUrl' in config && 'pollIntervalMs' in config
      ? (config as ResolvedSarvamConfig)
      : resolveSarvamConfig(config);
    this.tts = new SarvamTts(this.config);
  }

  async generateScript(title: string, noteMarkdown: string, languageCode?: string): Promise<{ title: string; turns: PodcastTurn[]; languageCode: string }> {
    const resolvedLang = resolveTtsLanguageCode(languageCode);
    const trimmedNotes = noteMarkdown.slice(0, 6000);
    const userPrompt = `Lecture title: ${title}
Language code to write dialogue in: ${resolvedLang}
Lecture notes:
${trimmedNotes}`;

    const response = await sarvamFetchJson<unknown>(
      this.config,
      SARVAM_CHAT_PATH,
      {
        method: 'POST',
        headers: bearerJsonHeaders(this.config.apiKey),
        body: JSON.stringify({
          model: SARVAM_NOTE_MODEL,
          reasoning_effort: null,
          temperature: 0.6,
          max_tokens: 1024,
          messages: [
            { role: 'system', content: PODCAST_SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      },
      'Sarvam Podcast Script',
    );

    const content = extractAssistantContent(response);
    const parsed = parsePodcastScript(content, title);
    if (parsed.turns.length === 0) {
      const fallback = buildLocalPodcastScript(title, noteMarkdown);
      return { ...fallback, languageCode: resolvedLang };
    }
    return { ...parsed, languageCode: resolvedLang };
  }

  async generate(title: string, noteMarkdown: string, languageCode?: string): Promise<PodcastRecapResult> {
    const { title: recapTitle, turns, languageCode: resolvedLang } = await this.generateScript(
      title,
      noteMarkdown,
      languageCode,
    );

    const wavParts: Uint8Array[] = [];
    for (const turn of turns) {
      const synthesized = await this.tts.synthesize(turn.text, {
        languageCode: resolvedLang,
        speaker: turn.voice,
        pace: 1.02,
        sampleRate: SARVAM_TTS_SAMPLE_RATE,
      });
      wavParts.push(synthesized.wavBytes);
    }

    const wavBytes = concatWavBuffers(wavParts, 260, SARVAM_TTS_SAMPLE_RATE);
    const blob = new Blob([wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength) as ArrayBuffer], {
      type: 'audio/wav',
    });

    return {
      title: recapTitle,
      script: turns,
      wavBytes,
      blob,
      languageCode: resolvedLang,
    };
  }
}

export function createSarvamPodcastGenerator(config: SarvamConfig): SarvamPodcastGenerator {
  return new SarvamPodcastGenerator(config);
}
