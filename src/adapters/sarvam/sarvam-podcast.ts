/**
 * Two-voice study podcast generator (Sarvam-105B script + Bulbul v3 voices).
 *
 * Turns a lecture note into a crisp 6-10 turn conversation between two hosts
 * (`shubh` as Tutor, `ritu` as Learner) and stitches their voices into one
 * playable WAV track.
 */

import { mapWithConcurrency } from '../text-helpers';
import {
  SarvamApiError,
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

export const MAX_PODCAST_NOTE_CHARS = 24_000;
export const SARVAM_PODCAST_TTS_CONCURRENCY = 3;

const PODCAST_SYSTEM_PROMPT = `You write warm, engaging, natural 2-speaker spoken study recaps based strictly on the provided lecture notes.
Return ONLY valid JSON with this shape:
{
  "title": "Short recap title",
  "turns": [
    { "speaker": "tutor", "text": "1-2 natural spoken sentences" },
    { "speaker": "learner", "text": "1-2 curious follow-up sentences" }
  ]
}
Rules:
- Exactly 6 to 8 turns alternating between "tutor" and "learner".
- NEVER read the raw video title (ignore pipes, hashtags, channel names, exam tags). Distill it into a short, natural 2 to 5 word topic name.
- Turn 1 MUST open warmly like a real podcast host talking to a friend, briefly naming the topic.
- Talk like real HUMANS, not a summary reader:
  - Use natural spoken bridges and light conversational reactions ("So first up,", "Right, and basically,", "Wait, so", "That makes sense,", "Here's the cool part,").
  - NEVER recite "Term: definition" or read headings like "Overview", "Key Takeaways", or bullet points.
  - Explain concepts naturally ("The first thing is kinetic energy, which is just...").
- Keep each turn concise (under 28 words) so the whole audio recap is ~45-60 seconds.
- No markdown, no stage directions, no emojis.`;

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

  const normalizeSpeaker = (raw: unknown, index: number): 'tutor' | 'learner' => {
    const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (['learner', 'student', 'guest', 'ritu', 'b', 'speaker2', 'speaker_2'].includes(s)) return 'learner';
    if (['tutor', 'teacher', 'host', 'aditya', 'a', 'speaker1', 'speaker_1'].includes(s)) return 'tutor';
    return index % 2 === 0 ? 'tutor' : 'learner';
  };

  const listCandidate =
    (Array.isArray(parsed?.turns) ? parsed!.turns : null) ??
    (Array.isArray(parsed?.dialogue) ? parsed!.dialogue : null) ??
    (Array.isArray(parsed?.script) ? parsed!.script : null) ??
    (Array.isArray(parsed?.conversation) ? parsed!.conversation : null) ??
    [];

  const turns: PodcastTurn[] = [];
  for (let i = 0; i < listCandidate.length; i += 1) {
    const item = listCandidate[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const rawText =
      typeof obj.text === 'string'
        ? obj.text
        : typeof obj.line === 'string'
          ? obj.line
          : typeof obj.content === 'string'
            ? obj.content
            : '';
    const text = rawText.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const speaker = normalizeSpeaker(obj.speaker ?? obj.role ?? obj.name, i);
    turns.push({
      speaker,
      name: speaker === 'tutor' ? 'Aditya' : 'Ritu',
      voice: speaker === 'tutor' ? BULBUL_V3_SPEAKERS.tutor : BULBUL_V3_SPEAKERS.learner,
      text,
    });
  }

  // Fallback parser for plain "Name: line" dialogue text if JSON parsing failed.
  if (turns.length === 0) {
    const lines = cleaned.split('\n').map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const m = /^(?:\*\*)?(Aditya|Ritu|Tutor|Learner|Host|Guest|Student|Teacher|Speaker\s*[12])(?:\*\*)?\s*[:\-]\s*(.+)$/i.exec(line);
      if (!m) continue;
      const speaker = normalizeSpeaker(m[1], turns.length);
      const text = m[2]!.replace(/^["']|["']$/g, '').trim();
      if (!text) continue;
      turns.push({
        speaker,
        name: speaker === 'tutor' ? 'Aditya' : 'Ritu',
        voice: speaker === 'tutor' ? BULBUL_V3_SPEAKERS.tutor : BULBUL_V3_SPEAKERS.learner,
        text,
      });
    }
  }

  const title = typeof parsed?.title === 'string' && parsed.title.trim()
    ? parsed.title.trim()
    : `${fallbackTitle} - Quick Recap`;
  return { title, turns };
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
    const notes = typeof noteMarkdown === 'string' ? noteMarkdown.trim() : '';
    if (!notes) {
      throw new SarvamApiError('There are no notes to turn into a recap yet.', { status: 0, retryable: false });
    }
    const trimmedNotes = notes.slice(0, MAX_PODCAST_NOTE_CHARS);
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
          reasoning_effort: 'none',
          temperature: 0.5,
          max_tokens: 4096,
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
      throw new SarvamApiError('The recap service returned an empty conversation. Try again in a moment.', {
        status: 0,
        retryable: true,
      });
    }
    return { ...parsed, languageCode: resolvedLang };
  }

  async generate(title: string, noteMarkdown: string, languageCode?: string): Promise<PodcastRecapResult> {
    const { title: recapTitle, turns, languageCode: resolvedLang } = await this.generateScript(
      title,
      noteMarkdown,
      languageCode,
    );

    const synthesized = await mapWithConcurrency(turns, SARVAM_PODCAST_TTS_CONCURRENCY, (turn) =>
      this.tts.synthesize(turn.text, {
        languageCode: resolvedLang,
        speaker: turn.voice,
        pace: 1.02,
        sampleRate: SARVAM_TTS_SAMPLE_RATE,
      }),
    );
    const wavParts = synthesized.map((part) => part.wavBytes).filter((part) => part.length > 0);
    if (wavParts.length === 0) {
      throw new SarvamApiError('The recap audio came back empty. Try again in a moment.', {
        status: 0,
        retryable: true,
      });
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
