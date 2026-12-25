import type { VideoSource } from './types';

/**
 * Reverse-engineered YouTube URL handling.
 *
 * YouTube is an SPA: the URL is the source of truth for "which video/playlist
 * context is active", while the <video> element and DOM lag behind navigation
 * by a few hundred milliseconds. These pure helpers are used both by the
 * content observer and the background service worker.
 */

export interface ParsedYouTubeUrl {
  isYouTube: boolean;
  isVideoPage: boolean;
  videoId: string | null;
  playlistId: string | null;
  /** 1-based index from `index=`; null when absent/invalid. */
  playlistIndex: number | null;
  source: VideoSource;
  /** Stable URL for the active video, retaining list/index when present. */
  canonicalUrl: string | null;
}

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{6,}$/;

export function isYouTubeHost(hostname: string): boolean {
  return YOUTUBE_HOSTS.has(hostname.toLowerCase());
}

function parsePositiveInt(value: string | null): number | null {
  if (!value) return null;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function cleanVideoId(value: string | null): string | null {
  if (!value) return null;
  return VIDEO_ID_PATTERN.test(value) ? value : null;
}

export function parseYouTubeUrl(rawUrl: string): ParsedYouTubeUrl {
  const fallback: ParsedYouTubeUrl = {
    isYouTube: false,
    isVideoPage: false,
    videoId: null,
    playlistId: null,
    playlistIndex: null,
    source: 'unknown',
    canonicalUrl: null,
  };

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return fallback;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return fallback;

  const host = url.hostname.toLowerCase();
  let source: VideoSource = 'unknown';
  let videoId: string | null = null;
  let playlistId: string | null = null;
  let playlistIndex: number | null = null;

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    videoId = cleanVideoId(url.pathname.split('/').filter(Boolean)[0] ?? null);
    source = 'watch';
  } else if (isYouTubeHost(host)) {
    const segments = url.pathname.split('/').filter(Boolean);
    const head = (segments[0] ?? '').toLowerCase();

    if (head === 'watch') {
      videoId = cleanVideoId(url.searchParams.get('v'));
      source = 'watch';
    } else if (head === 'shorts') {
      videoId = cleanVideoId(segments[1] ?? null);
      source = 'shorts';
    } else if (head === 'live') {
      videoId = cleanVideoId(segments[1] ?? null);
      source = 'live';
    } else if (head === 'embed' || head === 'v') {
      videoId = cleanVideoId(segments[1] ?? url.searchParams.get('v') ?? null);
      source = 'watch';
    }

    playlistId = url.searchParams.get('list')?.trim() || null;
    playlistIndex = parsePositiveInt(url.searchParams.get('index'));
  } else {
    return fallback;
  }

  if (!videoId) {
    return {
      isYouTube: isYouTubeHost(host) || host.endsWith('youtu.be'),
      isVideoPage: false,
      videoId: null,
      playlistId,
      playlistIndex,
      source,
      canonicalUrl: null,
    };
  }

  const canonical = new URL('https://www.youtube.com/watch');
  canonical.searchParams.set('v', videoId);
  if (playlistId) canonical.searchParams.set('list', playlistId);
  if (playlistIndex) canonical.searchParams.set('index', String(playlistIndex));

  return {
    isYouTube: true,
    isVideoPage: true,
    videoId,
    playlistId,
    playlistIndex,
    source: source === 'shorts' ? 'shorts' : source === 'live' ? 'live' : 'watch',
    canonicalUrl: canonical.toString(),
  };
}

export function isYouTubePageUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return (url.protocol === 'https:' || url.protocol === 'http:') && isYouTubeHost(url.hostname);
  } catch {
    return false;
  }
}

export function isYouTubeVideoUrl(rawUrl: string): boolean {
  const parsed = parseYouTubeUrl(rawUrl);
  return parsed.isYouTube && parsed.isVideoPage && parsed.videoId !== null;
}

/**
 * True for any regular web page the extension can observe (http/https).
 * Generic video pages are web pages that are not YouTube hosts.
 */
export function isWebPageUrl(rawUrl: string | undefined | null): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}
