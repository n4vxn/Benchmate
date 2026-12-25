import {
  UNKNOWN_CHANNEL_NAME,
  UNKNOWN_VIDEO_TITLE,
  type VideoChapter,
  type VideoMetadata,
} from '../shared/types';
import { clamp, parseClockToSeconds } from '../shared/format';
import type { ParsedYouTubeUrl } from '../shared/youtube-url';

/**
 * YouTube's player object exposes a few useful, long-standing internal hooks
 * (`getVideoData`, `getPlayerResponse`). They are optional: every read is
 * feature-detected and falls back to DOM/meta extraction when YouTube changes
 * them, so the observer degrades gracefully instead of breaking.
 */

interface PlayerVideoData {
  video_id?: unknown;
  title?: unknown;
  author?: unknown;
}

interface PlayerResponseLike {
  videoDetails?: {
    videoId?: unknown;
    title?: unknown;
    author?: unknown;
    lengthSeconds?: unknown;
    shortDescription?: unknown;
  };
}

interface YouTubePlayerElement extends HTMLElement {
  getVideoData?: () => PlayerVideoData;
  getPlayerResponse?: () => PlayerResponseLike;
}

function getPlayerElement(): YouTubePlayerElement | null {
  return (
    document.querySelector<YouTubePlayerElement>('#movie_player') ??
    document.querySelector<YouTubePlayerElement>('#shorts-player') ??
    document.querySelector<YouTubePlayerElement>('.html5-video-player')
  );
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The currently loaded player video id, when the player exposes it. */
export function getPlayerVideoId(): string | null {
  const player = getPlayerElement();
  if (!player?.getVideoData) return null;
  try {
    const id = asString(player.getVideoData().video_id);
    return id || null;
  } catch {
    return null;
  }
}

function cleanText(input: string | null | undefined, maxLength: number): string {
  if (!input) return '';
  const normalized = input.replace(/\u00a0/g, ' ').replace(/[\t\r\f\v]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  return normalized.slice(0, maxLength).trim();
}

function cleanTitle(input: string | null | undefined): string {
  if (!input) return '';
  let title = cleanText(input, 300);
  title = title.replace(/\s*[-–—]\s*YouTube\s*$/i, '').trim();
  if (!title || /^youtube( premium)?$/i.test(title)) return '';
  return title;
}

function cleanChannel(input: string | null | undefined): string {
  const channel = cleanText(input, 160).replace(/\s*[-–—]\s*YouTube\s*$/i, '').trim();
  if (!channel || /^youtube( premium)?$/i.test(channel)) return '';
  return channel;
}

function firstText(selectors: string[], root: ParentNode = document, maxLength = 500): string {
  for (const selector of selectors) {
    let element: Element | null = null;
    try {
      element = root.querySelector(selector);
    } catch {
      continue;
    }
    const text = cleanText(element?.textContent ?? '', maxLength);
    if (text) return text;
  }
  return '';
}

function metaContent(selectors: string[]): string {
  for (const selector of selectors) {
    const element = document.querySelector<HTMLMetaElement>(selector);
    const content = cleanText(element?.content ?? '', 500);
    if (content) return content;
  }
  return '';
}

/** True only when YouTube's own page metadata identifies this exact video. */
function metaMatchesVideo(videoId: string): boolean {
  const ogUrl = metaContent(['meta[property="og:url"]', 'meta[name="twitter:url"]']);
  if (ogUrl) return ogUrl.includes(videoId);
  const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ?? '';
  if (canonical) return canonical.includes(videoId);
  return false;
}

function getPlayerResponseFor(videoId: string): PlayerResponseLike['videoDetails'] | null {
  const player = getPlayerElement();
  if (!player?.getPlayerResponse) return null;
  try {
    const details = player.getPlayerResponse()?.videoDetails;
    if (!details) return null;
    const id = asString(details.videoId);
    if (id !== videoId) return null;
    return details;
  } catch {
    return null;
  }
}

function getPlayerVideoDataFor(videoId: string): PlayerVideoData | null {
  const player = getPlayerElement();
  if (!player?.getVideoData) return null;
  try {
    const data = player.getVideoData();
    const id = asString(data?.video_id);
    if (!id) return null;
    return id === videoId ? data : { video_id: id };
  } catch {
    return null;
  }
}

const WATCH_TITLE_SELECTORS = [
  'ytd-watch-metadata h1 yt-formatted-string',
  'ytd-watch-metadata h1',
  'h1.ytd-watch-metadata yt-formatted-string',
  '#title h1 yt-formatted-string',
  '#above-the-fold #title h1',
  'ytd-video-primary-info-renderer h1 yt-formatted-string',
];

const SHORTS_TITLE_SELECTORS = [
  'ytd-reel-video-renderer[is-active] #video-title',
  'ytd-reel-video-renderer[is-active] h2.title',
  'ytd-reel-video-renderer[is-active] .title.ytd-reel-video-renderer',
  'ytd-reel-video-renderer[is-active] [class*="title"]',
];

const WATCH_CHANNEL_SELECTORS = [
  'ytd-watch-metadata ytd-channel-name a',
  'ytd-watch-metadata ytd-channel-name yt-formatted-string',
  'ytd-watch-metadata #owner #channel-name a',
  '#owner #channel-name a',
  '#owner ytd-channel-name a',
  'ytd-video-owner-renderer ytd-channel-name a',
  '#upload-info #channel-name a',
  '#upload-info ytd-channel-name a',
];

const SHORTS_CHANNEL_SELECTORS = [
  'ytd-reel-video-renderer[is-active] #channel-name a',
  'ytd-reel-video-renderer[is-active] ytd-channel-name a',
  'ytd-reel-video-renderer[is-active] #channel-name yt-formatted-string',
  'ytd-reel-video-renderer[is-active] [class*="channel"] a',
];

const PLAYLIST_TITLE_SELECTORS = [
  'ytd-playlist-panel-renderer #playlist-title a',
  'ytd-playlist-panel-renderer #playlist-title yt-formatted-string',
  'ytd-playlist-panel-renderer #playlist-title',
  'ytd-playlist-panel-renderer #header h3 a',
  'ytd-playlist-panel-renderer #header h3',
  'ytd-playlist-panel-renderer .playlist-title',
  '#playlist-title a',
  '#playlist-title yt-formatted-string',
  '#playlist-title-text',
];

const DESCRIPTION_SELECTORS = [
  'ytd-watch-metadata #description-inline-expander',
  '#description-inline-expander',
  'ytd-text-inline-expander#description-inline-expander',
  '#description ytd-text-inline-expander',
  '#description.ytd-watch-metadata',
];

function extractDomTitle(parsed: ParsedYouTubeUrl): string {
  const selectors = parsed.source === 'shorts' ? [...SHORTS_TITLE_SELECTORS, ...WATCH_TITLE_SELECTORS] : WATCH_TITLE_SELECTORS;
  return cleanTitle(firstText(selectors));
}

function extractDomChannel(parsed: ParsedYouTubeUrl): string {
  const selectors = parsed.source === 'shorts' ? [...SHORTS_CHANNEL_SELECTORS, ...WATCH_CHANNEL_SELECTORS] : WATCH_CHANNEL_SELECTORS;
  return cleanChannel(firstText(selectors));
}

function extractChaptersFromDom(): VideoChapter[] {
  const nodes = document.querySelectorAll('ytd-macro-markers-list-item-renderer');
  const chapters: VideoChapter[] = [];
  const seen = new Set<number>();
  nodes.forEach((node) => {
    const timeText = firstText(['#time-marker', '#thumbnail-overlay .badge-shape-wiz__text', '.ytd-macro-markers-list-item-renderer'], node);
    const time = parseClockToSeconds(timeText);
    const title = cleanText(
      firstText(['#details h4 a', '#details h4', 'h4', '#title'], node),
      160,
    );
    if (time === null || !title || seen.has(time)) return;
    seen.add(time);
    chapters.push({ time, title });
  });
  chapters.sort((a, b) => a.time - b.time);
  return chapters.slice(0, 80);
}

function extractDomDuration(): number {
  const durationText = firstText(['.ytp-time-duration']);
  const seconds = parseClockToSeconds(durationText);
  return seconds !== null && seconds > 0 ? seconds : 0;
}

/**
 * Extract clean, current-video metadata. DOM and player values are only used
 * when they plausibly belong to `parsed.videoId`; while YouTube's SPA swaps
 * players we prefer previous cache values over stale previous-video text.
 */
export function extractVideoMetadata(
  parsed: ParsedYouTubeUrl,
  video: HTMLVideoElement | null,
  cache?: ReadonlyMap<string, VideoMetadata>,
): VideoMetadata {
  const videoId = parsed.videoId ?? '';
  const cached = videoId ? cache?.get(videoId) ?? null : null;

  const playerData = getPlayerVideoDataFor(videoId);
  const playerMismatch = Boolean(playerData?.video_id && playerData.video_id !== videoId);
  const response = getPlayerResponseFor(videoId);
  const metaIsCurrent = metaMatchesVideo(videoId);
  const canUseDom = !playerMismatch;

  let title = '';
  if (response) title = cleanTitle(asString(response.title));
  if (!title && playerData) title = cleanTitle(asString(playerData.title));
  if (!title && canUseDom) title = extractDomTitle(parsed);
  if (!title && canUseDom && metaIsCurrent) {
    title = cleanTitle(metaContent(['meta[name="title"]', 'meta[property="og:title"]', 'meta[name="twitter:title"]']));
  }
  if (!title && cached) title = cached.title;

  let channel = '';
  if (response) channel = cleanChannel(asString(response.author));
  if (!channel && playerData) channel = cleanChannel(asString(playerData.author));
  if (!channel && canUseDom) channel = extractDomChannel(parsed);
  if (!channel && canUseDom && metaIsCurrent) {
    channel = cleanChannel(metaContent(['meta[name="author"]', 'meta[itemprop="author"]']));
  }
  if (!channel && cached) channel = cached.channel;

  let description = '';
  if (response) description = cleanText(asString(response.shortDescription), 6000);
  if (!description && canUseDom && metaIsCurrent) {
    // Open Graph descriptions are short and clean even before the player's
    // detailed response is available; prefer them over the expanded DOM, which
    // includes hidden UI panels until YouTube finishes hydrating.
    description = cleanText(metaContent(['meta[name="description"]', 'meta[property="og:description"]']), 6000);
  }
  if (!description && canUseDom) {
    description = cleanText(firstText(DESCRIPTION_SELECTORS, document, 8000), 6000);
    if (description.length > 3000) description = description.slice(0, 3000).trim();
  }
  if (!description && cached) description = cached.description;

  let duration = 0;
  const responseDuration = Number(asString(response?.lengthSeconds));
  if (Number.isFinite(responseDuration) && responseDuration > 0) duration = responseDuration;
  if (!duration && canUseDom && video && Number.isFinite(video.duration) && video.duration > 0) {
    duration = video.duration;
  }
  if (!duration && canUseDom) duration = extractDomDuration();
  if (!duration && cached) duration = cached.duration;
  duration = clamp(duration, 0, 24 * 60 * 60);

  let playlistTitle: string | null = null;
  if (parsed.playlistId) {
    let domPlaylistTitle = canUseDom ? cleanText(firstText(PLAYLIST_TITLE_SELECTORS), 240) : '';
    // Some selector may grab an entire panel; keep the first line only.
    if (domPlaylistTitle.length > 160) domPlaylistTitle = domPlaylistTitle.split('\n')[0]?.slice(0, 160) ?? '';
    if (domPlaylistTitle) {
      playlistTitle = domPlaylistTitle;
    } else if (cached && cached.playlistId === parsed.playlistId && cached.playlistTitle) {
      playlistTitle = cached.playlistTitle;
    } else {
      playlistTitle = null;
    }
  }

  let chapters: VideoChapter[] = [];
  if (canUseDom) chapters = extractChaptersFromDom();
  if (chapters.length === 0 && cached && cached.chapters.length > 0) chapters = cached.chapters;

  const metadata: VideoMetadata = {
    videoId,
    title: title || cached?.title || UNKNOWN_VIDEO_TITLE,
    channel: channel || cached?.channel || UNKNOWN_CHANNEL_NAME,
    url: parsed.canonicalUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    duration,
    playlistId: parsed.playlistId,
    playlistTitle,
    playlistIndex: parsed.playlistIndex,
    description,
    chapters,
    source: parsed.source,
  };

  if (cached) {
    // Do not regress good metadata during SPA transitions.
    if (metadata.title === UNKNOWN_VIDEO_TITLE && cached.title !== UNKNOWN_VIDEO_TITLE) metadata.title = cached.title;
    if (metadata.channel === UNKNOWN_CHANNEL_NAME && cached.channel !== UNKNOWN_CHANNEL_NAME) metadata.channel = cached.channel;
    if (metadata.duration === 0 && cached.duration > 0) metadata.duration = cached.duration;
    if (!metadata.description && cached.description) metadata.description = cached.description;
  }

  return metadata;
}

/** Stable comparison for detecting meaningful METADATA_UPDATED events. */
export function metadataSignature(metadata: VideoMetadata): string {
  return JSON.stringify([
    metadata.title,
    metadata.channel,
    metadata.duration,
    metadata.playlistId,
    metadata.playlistTitle,
    metadata.playlistIndex,
    metadata.description,
    metadata.chapters.map((chapter) => [chapter.time, chapter.title]),
    metadata.source,
    metadata.url,
  ]);
}
