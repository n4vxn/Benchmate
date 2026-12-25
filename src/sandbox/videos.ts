/** Manifest types + loader for the dummy TubeLab videos. */

export interface SandboxVideo {
  id: string;
  /** Clean "TubeLab" title shown on the dummy site (and used as the tab title). */
  title: string;
  channel: string;
  description: string;
  /** BCP-47-ish language code, e.g. "hi", "en", "ta". */
  language: string;
  languageLabel: string;
  durationSec: number;
  file: string;
  poster?: string;
  sourceUrl: string;
  /** Original title on the source platform (kept for attribution). */
  sourceTitle?: string;
  uploader?: string;
  license?: string;
  clipRangeSec?: [number, number];
}

const VIDEOS_URL = '/sandbox/videos.json';

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function normalizeVideo(raw: unknown): SandboxVideo | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = asString(record.id).trim();
  const file = asString(record.file).trim();
  if (!id || !file) return null;
  const duration = Number(record.durationSec);
  const language = asString(record.language, 'en').trim() || 'en';
  return {
    id,
    title: asString(record.title, 'Untitled video').trim() || 'Untitled video',
    channel: asString(record.channel, 'TubeLab').trim() || 'TubeLab',
    description: asString(record.description).trim(),
    language,
    languageLabel: asString(record.languageLabel, language.toUpperCase()).trim() || language.toUpperCase(),
    durationSec: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
    file,
    poster: asString(record.poster).trim() || undefined,
    sourceUrl: asString(record.sourceUrl).trim(),
    sourceTitle: asString(record.sourceTitle).trim() || undefined,
    uploader: asString(record.uploader).trim() || undefined,
    license: asString(record.license).trim() || undefined,
    clipRangeSec: Array.isArray(record.clipRangeSec) && record.clipRangeSec.length === 2
      ? [Number(record.clipRangeSec[0]) || 0, Number(record.clipRangeSec[1]) || 0]
      : undefined,
  };
}

export async function loadSandboxVideos(signal?: AbortSignal): Promise<SandboxVideo[]> {
  const response = await fetch(VIDEOS_URL, { signal, cache: 'no-cache' });
  if (!response.ok) throw new Error(`Could not load the video manifest (${response.status} ${response.statusText})`);
  const data: unknown = await response.json();
  if (!Array.isArray(data)) throw new Error('The video manifest is not a list.');
  return data.map(normalizeVideo).filter((video): video is SandboxVideo => video !== null);
}

/** 80 → "1:20". */
export function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** 1345000 → "1.3M views" (purely decorative dummy metadata). */
export function formatViews(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  const views = 18000 + (hash % 880000);
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1)}M views`;
  return `${(views / 1000).toFixed(1)}K views`;
}

export function languageTone(language: string): string {
  switch (language) {
    case 'hi':
      return 'saffron';
    case 'ta':
      return 'teal';
    case 'te':
      return 'amber';
    case 'bn':
      return 'rose';
    default:
      return 'ink';
  }
}
