import type {
  ContentStateSnapshot,
  EndedEvent,
  MetadataUpdatedEvent,
  PauseEvent,
  PlayEvent,
  SeekEvent,
  TickEvent,
  VideoLoadedEvent,
  VideoMetadata,
  VideoUnloadedEvent,
  YouTubeEvent,
} from '../../shared/types';
import { metadataSignature } from '../metadata';
import type { ContentObserver, EventSink } from './types';

/**
 * GenericObserver is the fallback adapter for any HTTP(S) page that is not
 * YouTube. The content script is injected programmatically (activeTab +
 * chrome.scripting), so the observer relies only on standard DOM primitives:
 * one elected <video> element, its native media events, and a 500ms reconcile
 * tick. Pages without any <video> (audio players, canvas/WebGL players) still
 * work as "audio-only": the tab's captured audio is recorded as soon as the
 * user starts listening, with a synthetic, URL-derived metadata record.
 */

/** Minimum layout area (px²) a <video> must occupy to be considered a real player. */
export const GENERIC_VIDEO_MIN_WIDTH = 160;
export const GENERIC_VIDEO_MIN_HEIGHT = 90;
export const GENERIC_VIDEO_MIN_AREA = GENERIC_VIDEO_MIN_WIDTH * GENERIC_VIDEO_MIN_HEIGHT;
export const GENERIC_TICK_INTERVAL_MS = 500;
export const GENERIC_TITLE_MAX_LENGTH = 300;
export const GENERIC_DESCRIPTION_MAX_LENGTH = 2000;
export const GENERIC_MAX_DURATION_SECONDS = 24 * 60 * 60;

const FALLBACK_TITLE = 'Untitled video';
const FALLBACK_CHANNEL = 'Unknown site';

/* -------------------------------------------------------------------------- */
/* Injectable environment (lets unit tests run without jsdom)                 */
/* -------------------------------------------------------------------------- */

type LooseStyle = {
  display?: string | null;
  visibility?: string | null;
  opacity?: string | number | null;
} | null;

type StyleGetter = (element: Element) => LooseStyle;

export interface GenericObserverWindow {
  setInterval(handler: () => void, timeout?: number): unknown;
  clearInterval(id: unknown): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  getComputedStyle?: StyleGetter;
  innerWidth?: number;
  innerHeight?: number;
}

export interface GenericObserverEnvironment {
  document: Document;
  window: GenericObserverWindow;
  location: { href: string };
}

function defaultEnvironment(): GenericObserverEnvironment {
  const doc = typeof document !== 'undefined' ? document : ({} as Document);
  const win = (typeof window !== 'undefined' ? window : {}) as unknown as GenericObserverWindow;
  const loc = typeof location !== 'undefined' ? location : { href: '' };
  return { document: doc, window: win, location: loc };
}

/* -------------------------------------------------------------------------- */
/* Pure helpers: main-video election                                          */
/* -------------------------------------------------------------------------- */

export interface GenericViewport {
  width: number;
  height: number;
}

function readStyleGetter(video: HTMLVideoElement, getStyle?: StyleGetter): StyleGetter | null {
  if (getStyle) return getStyle;
  try {
    const view = video.ownerDocument?.defaultView;
    if (view && typeof view.getComputedStyle === 'function') {
      return (element: Element) => view.getComputedStyle(element) as unknown as LooseStyle;
    }
  } catch {
    // Fall through: no computed style available.
  }
  return null;
}

function isVideoHidden(video: HTMLVideoElement, getStyle?: StyleGetter): boolean {
  try {
    const getter = readStyleGetter(video, getStyle);
    if (!getter) return false;
    const style = getter(video);
    if (!style) return false;
    if (style.display === 'none') return true;
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return true;
    const opacity = style.opacity;
    if (opacity !== undefined && opacity !== null && opacity !== '') {
      const numeric = typeof opacity === 'number' ? opacity : Number(opacity);
      if (Number.isFinite(numeric) && numeric === 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

interface VideoRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function readVideoRect(video: HTMLVideoElement): VideoRect | null {
  try {
    const rect = video.getBoundingClientRect();
    if (!rect) return null;
    const width = Number(rect.width);
    const height = Number(rect.height);
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    const left = Number.isFinite(Number(rect.left)) ? Number(rect.left) : 0;
    const top = Number.isFinite(Number(rect.top)) ? Number(rect.top) : 0;
    return { left, top, width, height };
  } catch {
    return null;
  }
}

function visibleAreaInViewport(rect: VideoRect, viewport?: GenericViewport): number {
  if (!viewport || !(viewport.width > 0) || !(viewport.height > 0)) return 0;
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  const overlapX = Math.max(0, Math.min(right, viewport.width) - Math.max(rect.left, 0));
  const overlapY = Math.max(0, Math.min(bottom, viewport.height) - Math.max(rect.top, 0));
  return overlapX * overlapY;
}

/**
 * Elect the main video on a page: visible (not display:none / hidden / opacity 0),
 * with layout area of at least 160×90 px. Largest area wins; ties break on
 * in-viewport intersection area, then playing state, then readyState. A video
 * does NOT need to be inside the viewport to win (a scrolled-away playing
 * lecture stays elected).
 */
export function chooseMainVideo(
  videos: ArrayLike<HTMLVideoElement>,
  viewport?: GenericViewport,
  getStyle?: StyleGetter,
): HTMLVideoElement | null {
  if (!videos || typeof videos.length !== 'number') return null;

  const candidates: Array<{
    video: HTMLVideoElement;
    area: number;
    visibleArea: number;
    playing: boolean;
    readyState: number;
  }> = [];

  for (let i = 0; i < videos.length; i += 1) {
    const video = videos[i];
    if (!video) continue;
    if (isVideoHidden(video, getStyle)) continue;
    const rect = readVideoRect(video);
    if (!rect || rect.width <= 0 || rect.height <= 0) continue;
    const area = rect.width * rect.height;
    if (!Number.isFinite(area) || area < GENERIC_VIDEO_MIN_AREA) continue;
    const playing = video.paused !== true && video.ended !== true;
    const readyState = Number.isFinite(Number(video.readyState)) ? Number(video.readyState) : 0;
    candidates.push({
      video,
      area,
      visibleArea: visibleAreaInViewport(rect, viewport),
      playing,
      readyState,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (b.area !== a.area) return b.area - a.area;
    if (b.visibleArea !== a.visibleArea) return b.visibleArea - a.visibleArea;
    if (a.playing !== b.playing) return a.playing ? -1 : 1;
    return b.readyState - a.readyState;
  });
  return candidates[0]?.video ?? null;
}

/* -------------------------------------------------------------------------- */
/* Pure helpers: stable generic video id                                      */
/* -------------------------------------------------------------------------- */

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'si',
  'ref',
  'ref_src',
  'ref_url',
]);

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.startsWith('utm_') || TRACKING_PARAMS.has(lower);
}

/**
 * Canonical form of a generic page URL used for identity: no hash, no tracking
 * params, remaining query params sorted deterministically.
 */
export function normalizeGenericUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    const keys = Array.from(new Set(url.searchParams.keys()));
    for (const key of keys) {
      if (isTrackingParam(key)) url.searchParams.delete(key);
    }
    const entries = Array.from(url.searchParams.entries()).sort(([keyA, valueA], [keyB, valueB]) => {
      if (keyA !== keyB) return keyA < keyB ? -1 : 1;
      if (valueA === valueB) return 0;
      return valueA < valueB ? -1 : 1;
    });
    const params = new URLSearchParams();
    for (const [key, value] of entries) params.append(key, value);
    const query = params.toString();
    return `${url.origin}${url.pathname}${query ? `?${query}` : ''}`;
  } catch {
    return rawUrl.split('#')[0] ?? rawUrl;
  }
}

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Stable `web_<base36>` id derived from the normalized URL. Two seeded
 * FNV-1a 32-bit passes are combined into a 53-bit-safe integer so distinct
 * paths/queries almost never collide while staying stable across reloads.
 */
export function deriveGenericVideoId(rawUrl: string): string {
  const normalized = normalizeGenericUrl(rawUrl);
  const first = fnv1a32(normalized);
  const second = fnv1a32(normalized, (first ^ 0x9e3779b9) >>> 0);
  const combined = (first >>> 11) * 0x100000000 + second;
  return `web_${combined.toString(36)}`;
}

/* -------------------------------------------------------------------------- */
/* Pure helpers: metadata                                                     */
/* -------------------------------------------------------------------------- */

function cleanText(input: string | null | undefined, maxLength: number): string {
  if (typeof input !== 'string' || !input) return '';
  const normalized = input.replace(/\s+/g, ' ').trim();
  return normalized.slice(0, maxLength).trim();
}

function firstMetaContent(doc: Document, selectors: string[], maxLength: number): string {
  for (const selector of selectors) {
    try {
      const element = doc.querySelector<HTMLMetaElement>(selector);
      const content = cleanText(element?.content ?? '', maxLength);
      if (content) return content;
    } catch {
      // Malformed selector or unsupported document: try the next one.
    }
  }
  return '';
}

function readHost(rawHref: string): string {
  try {
    return new URL(rawHref).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function pageFields(doc: Document, href: string): {
  videoId: string;
  title: string;
  channel: string;
  description: string;
} {
  const title =
    cleanText(doc?.title ?? '', GENERIC_TITLE_MAX_LENGTH) ||
    cleanText(firstMetaContent(doc, ['meta[property="og:title"]', 'meta[name="twitter:title"]'], GENERIC_TITLE_MAX_LENGTH), GENERIC_TITLE_MAX_LENGTH) ||
    FALLBACK_TITLE;
  const channel =
    cleanText(firstMetaContent(doc, ['meta[property="og:site_name"]', 'meta[name="application-name"]'], 160), 160) ||
    readHost(href) ||
    FALLBACK_CHANNEL;
  const description = cleanText(
    firstMetaContent(doc, ['meta[name="description"]', 'meta[property="og:description"]'], GENERIC_DESCRIPTION_MAX_LENGTH),
    GENERIC_DESCRIPTION_MAX_LENGTH,
  );
  return { videoId: deriveGenericVideoId(href), title, channel, description };
}

function readGenericDuration(video: HTMLVideoElement | null): number {
  if (!video) return 0;
  const raw = Number(video.duration);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(raw, GENERIC_MAX_DURATION_SECONDS);
}

/**
 * Generic metadata for a normal video page. Generic sessions are always
 * standalone individual videos: the site name goes in `channel`, never in a
 * synthetic playlist.
 */
export function extractGenericMetadata(
  video: HTMLVideoElement | null,
  doc: Document = document,
  href: string = location.href,
): VideoMetadata {
  const fields = pageFields(doc, href);
  return {
    videoId: fields.videoId,
    title: fields.title,
    channel: fields.channel,
    url: href,
    duration: readGenericDuration(video),
    playlistId: null,
    playlistTitle: null,
    playlistIndex: null,
    description: fields.description,
    chapters: [],
    source: 'unknown',
    sourceType: 'generic',
  };
}

/** Synthetic metadata for pages that play audio without a <video> element. */
export function extractGenericAudioOnlyMetadata(
  doc: Document = document,
  href: string = location.href,
): VideoMetadata {
  const fields = pageFields(doc, href);
  return {
    videoId: fields.videoId,
    title: fields.title,
    channel: fields.channel,
    url: href,
    duration: 0,
    playlistId: null,
    playlistTitle: null,
    playlistIndex: null,
    description: fields.description,
    chapters: [],
    source: 'unknown',
    sourceType: 'audio-only',
  };
}

/* -------------------------------------------------------------------------- */
/* Observer                                                                   */
/* -------------------------------------------------------------------------- */

type ObserverMode = 'idle' | 'video' | 'audio-only' | 'unloaded';

interface MediaState {
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  playbackRate: number;
  ended: boolean;
}

interface VideoListener {
  type: string;
  handler: () => void;
}

export class GenericObserver implements ContentObserver {
  private readonly emitSink: EventSink;
  private readonly env: GenericObserverEnvironment;

  private videoEl: HTMLVideoElement | null = null;
  private videoListeners: VideoListener[] = [];

  private mode: ObserverMode = 'idle';
  private loadedVideoId: string | null = null;
  private lastEmittedMetadataSig = '';
  private lastKnownHref = '';
  private lastKnownPaused = true;
  private endedForVideo = false;

  private timer: unknown = null;
  private started = false;

  constructor(onEvent: EventSink, env?: Partial<GenericObserverEnvironment>) {
    this.emitSink = onEvent;
    const base = env?.document && env?.window && env?.location ? (env as GenericObserverEnvironment) : defaultEnvironment();
    this.env = {
      document: env?.document ?? base.document,
      window: env?.window ?? base.window,
      location: env?.location ?? base.location,
    };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.mode = 'idle';
    this.loadedVideoId = null;
    this.lastEmittedMetadataSig = '';
    this.lastKnownPaused = true;
    this.endedForVideo = false;
    this.lastKnownHref = this.env.location.href;

    try {
      this.env.window.addEventListener('popstate', this.handleNavigation);
      this.env.window.addEventListener('hashchange', this.handleNavigation);
      this.env.window.addEventListener('pagehide', this.handlePageHide);
    } catch {
      // Missing DOM APIs: ticks still reconcile.
    }

    this.reconcile(true);
    try {
      this.timer = this.env.window.setInterval(this.handleTick, GENERIC_TICK_INTERVAL_MS);
    } catch {
      this.timer = null;
    }
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    try {
      this.env.window.removeEventListener('popstate', this.handleNavigation);
      this.env.window.removeEventListener('hashchange', this.handleNavigation);
      this.env.window.removeEventListener('pagehide', this.handlePageHide);
    } catch {
      // Ignore teardown failures.
    }
    if (this.timer !== null) {
      try {
        this.env.window.clearInterval(this.timer);
      } catch {
        // Ignore teardown failures.
      }
      this.timer = null;
    }
    this.detachVideo();
    this.mode = 'idle';
    this.loadedVideoId = null;
    this.lastEmittedMetadataSig = '';
    this.lastKnownPaused = true;
    this.endedForVideo = false;
  }

  getStateSnapshot(): ContentStateSnapshot {
    const href = this.currentHref();
    const video = this.electedVideo();
    if (video) {
      const metadata = extractGenericMetadata(video, this.env.document, href);
      const media = this.readMediaState(video);
      return {
        video: metadata,
        currentTime: media.currentTime,
        duration: media.duration || metadata.duration,
        isPlaying: media.isPlaying,
        isAd: false,
        playbackRate: media.playbackRate,
        capturedAt: Date.now(),
      };
    }
    const metadata = extractGenericAudioOnlyMetadata(this.env.document, href);
    return {
      video: metadata,
      currentTime: 0,
      duration: 0,
      isPlaying: true,
      isAd: false,
      playbackRate: 1,
      capturedAt: Date.now(),
    };
  }

  getActiveVideoElement(): HTMLVideoElement | null {
    if (this.mode === 'audio-only') return null;
    if (this.videoEl && this.isVideoConnected(this.videoEl)) return this.videoEl;
    return this.findMainVideo();
  }

  /* ------------------------------ DOM access ----------------------------- */

  private currentHref(): string {
    try {
      const href = this.env.location?.href;
      return typeof href === 'string' ? href : '';
    } catch {
      return '';
    }
  }

  private queryVideos(): HTMLVideoElement[] {
    try {
      const list = this.env.document?.querySelectorAll?.('video');
      if (!list) return [];
      const videos: HTMLVideoElement[] = [];
      for (let i = 0; i < list.length; i += 1) {
        const video = list[i];
        if (video) videos.push(video as HTMLVideoElement);
      }
      return videos;
    } catch {
      return [];
    }
  }

  private getViewport(): GenericViewport | undefined {
    try {
      const width = Number(this.env.window.innerWidth ?? this.env.document?.defaultView?.innerWidth);
      const height = Number(this.env.window.innerHeight ?? this.env.document?.defaultView?.innerHeight);
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        return { width, height };
      }
    } catch {
      // No viewport information.
    }
    return undefined;
  }

  private findMainVideo(): HTMLVideoElement | null {
    const getStyle = this.env.window.getComputedStyle
      ? (element: Element): LooseStyle => this.env.window.getComputedStyle?.(element) ?? null
      : undefined;
    return chooseMainVideo(this.queryVideos(), this.getViewport(), getStyle);
  }

  private isVideoConnected(video: HTMLVideoElement): boolean {
    const connected = (video as unknown as { isConnected?: unknown }).isConnected;
    return connected !== false;
  }

  private electedVideo(): HTMLVideoElement | null {
    if (this.videoEl && this.isVideoConnected(this.videoEl)) return this.videoEl;
    return this.findMainVideo();
  }

  /* ------------------------------ Listeners ------------------------------ */

  private readonly handleNavigation = (): void => {
    this.reconcile(true);
  };

  private readonly handlePageHide = (): void => {
    const wasLoaded = this.loadedVideoId !== null || this.mode === 'video' || this.mode === 'audio-only';
    if (wasLoaded) this.emitUnloaded(this.currentHref());
    this.mode = 'unloaded';
    this.detachVideo();
  };

  private attachVideo(video: HTMLVideoElement): void {
    if (video === this.videoEl) return;
    this.detachVideo();
    this.videoEl = video;
    const add = (type: string, handler: () => void): void => {
      try {
        video.addEventListener(type, handler);
        this.videoListeners.push({ type, handler });
      } catch {
        // Missing addEventListener: the reconcile tick still tracks state.
      }
    };
    add('play', this.handleNativePlay);
    add('playing', this.handleNativePlay);
    add('pause', this.handleNativePause);
    add('ended', this.handleNativeEnded);
    add('seeked', this.handleNativeSeeked);
    add('ratechange', this.handleNativeRateChange);
    add('loadedmetadata', this.handleNativeMediaMetadata);
    add('durationchange', this.handleNativeMediaMetadata);
    add('loadeddata', this.handleNativeMediaMetadata);
  }

  private detachVideo(): void {
    const video = this.videoEl;
    if (video) {
      for (const { type, handler } of this.videoListeners) {
        try {
          video.removeEventListener(type, handler);
        } catch {
          // Ignore teardown failures.
        }
      }
    }
    this.videoListeners = [];
    this.videoEl = null;
  }

  /* ------------------------------ Metadata ------------------------------- */

  private emitVideoLoaded(video: HTMLVideoElement, videoId: string, href: string): void {
    const metadata = extractGenericMetadata(video, this.env.document, href);
    const media = this.readMediaState(video);
    this.mode = 'video';
    this.loadedVideoId = videoId;
    this.lastEmittedMetadataSig = metadataSignature(metadata);
    this.lastKnownPaused = video.paused === true || video.ended === true;
    this.endedForVideo = false;
    const event: VideoLoadedEvent = {
      type: 'VIDEO_LOADED',
      at: Date.now(),
      url: href,
      videoId,
      video: metadata,
      currentTime: media.currentTime,
      duration: media.duration || metadata.duration,
      isPlaying: media.isPlaying,
      isAd: false,
      playbackRate: media.playbackRate,
    };
    this.emit(event);
  }

  private emitAudioOnlyLoaded(videoId: string, href: string): void {
    const metadata = extractGenericAudioOnlyMetadata(this.env.document, href);
    this.mode = 'audio-only';
    this.loadedVideoId = videoId;
    this.lastEmittedMetadataSig = metadataSignature(metadata);
    this.lastKnownPaused = false;
    this.endedForVideo = false;
    const event: VideoLoadedEvent = {
      type: 'VIDEO_LOADED',
      at: Date.now(),
      url: href,
      videoId,
      video: metadata,
      currentTime: 0,
      duration: 0,
      isPlaying: true,
      isAd: false,
      playbackRate: 1,
    };
    this.emit(event);
  }

  private emitUnloaded(href: string): void {
    this.loadedVideoId = null;
    this.lastEmittedMetadataSig = '';
    this.endedForVideo = false;
    this.lastKnownPaused = true;
    const event: VideoUnloadedEvent = {
      type: 'VIDEO_UNLOADED',
      at: Date.now(),
      url: href,
      videoId: null,
    };
    this.emit(event);
  }

  private refreshMetadata(): void {
    if (this.mode !== 'video' || !this.videoEl || !this.loadedVideoId) return;
    const href = this.currentHref();
    const metadata = extractGenericMetadata(this.videoEl, this.env.document, href);
    const signature = metadataSignature(metadata);
    if (signature === this.lastEmittedMetadataSig) return;
    this.lastEmittedMetadataSig = signature;
    const event: MetadataUpdatedEvent = {
      type: 'METADATA_UPDATED',
      at: Date.now(),
      url: metadata.url,
      videoId: this.loadedVideoId,
      video: metadata,
      duration: metadata.duration,
    };
    this.emit(event);
  }

  private refreshAudioOnlyMetadata(): void {
    if (this.mode !== 'audio-only' || !this.loadedVideoId) return;
    const href = this.currentHref();
    const metadata = extractGenericAudioOnlyMetadata(this.env.document, href);
    const signature = metadataSignature(metadata);
    if (signature === this.lastEmittedMetadataSig) return;
    this.lastEmittedMetadataSig = signature;
    const event: MetadataUpdatedEvent = {
      type: 'METADATA_UPDATED',
      at: Date.now(),
      url: metadata.url,
      videoId: this.loadedVideoId,
      video: metadata,
      duration: 0,
    };
    this.emit(event);
  }

  /* ------------------------------ Reconcile ------------------------------ */

  private reconcile(force: boolean): void {
    if (!this.started) return;
    const href = this.currentHref();
    const urlChanged = href !== this.lastKnownHref;
    if (urlChanged) this.lastKnownHref = href;

    const videoId = deriveGenericVideoId(href);
    const video = this.findMainVideo();

    if (video) {
      const changed = this.mode !== 'video' || this.videoEl !== video || this.loadedVideoId !== videoId;
      if (changed) {
        this.attachVideo(video);
        this.emitVideoLoaded(video, videoId, href);
      } else {
        this.refreshMetadata();
      }
      return;
    }

    // No main <video> on the page.
    if (this.mode === 'video') {
      // A real video disappeared (removed, or the player unmounted): report it.
      this.detachVideo();
      this.emitUnloaded(href);
      this.mode = 'unloaded';
      return;
    }
    if (this.mode === 'unloaded' && !urlChanged && !force) {
      // Stay quiet after an unload until a video returns or the page navigates.
      return;
    }
    this.detachVideo();
    if (this.mode === 'audio-only' && this.loadedVideoId === videoId && !urlChanged && !force) {
      this.refreshAudioOnlyMetadata();
      return;
    }
    this.emitAudioOnlyLoaded(videoId, href);
  }

  /* --------------------------- Native media events ----------------------- */

  private isEventForLoadedVideo(): boolean {
    return this.mode === 'video' && this.loadedVideoId !== null && this.videoEl !== null;
  }

  private readonly handleNativePlay = (): void => {
    if (!this.isEventForLoadedVideo()) return;
    const video = this.videoEl;
    const videoId = this.loadedVideoId;
    if (!video || !videoId) return;
    this.endedForVideo = false;
    if (!this.lastKnownPaused) return; // play + playing fire back-to-back
    this.lastKnownPaused = false;
    const media = this.readMediaState(video);
    const event: PlayEvent = {
      type: 'PLAY',
      at: Date.now(),
      url: this.currentHref(),
      videoId,
      currentTime: media.currentTime,
      duration: media.duration,
      playbackRate: media.playbackRate,
    };
    this.emit(event);
  };

  private readonly handleNativePause = (): void => {
    if (!this.isEventForLoadedVideo()) return;
    const video = this.videoEl;
    const videoId = this.loadedVideoId;
    if (!video || !videoId) return;
    // 'ended' fires its own event and pause may follow; do not report a pause then.
    if (this.endedForVideo || video.ended === true) return;
    if (this.lastKnownPaused) return;
    this.lastKnownPaused = true;
    const media = this.readMediaState(video);
    const event: PauseEvent = {
      type: 'PAUSE',
      at: Date.now(),
      url: this.currentHref(),
      videoId,
      currentTime: media.currentTime,
      duration: media.duration,
      playbackRate: media.playbackRate,
    };
    this.emit(event);
  };

  private readonly handleNativeEnded = (): void => {
    if (!this.isEventForLoadedVideo()) return;
    if (this.endedForVideo) return;
    const video = this.videoEl;
    const videoId = this.loadedVideoId;
    if (!video || !videoId) return;
    this.endedForVideo = true;
    this.lastKnownPaused = true;
    const media = this.readMediaState(video);
    const event: EndedEvent = {
      type: 'ENDED',
      at: Date.now(),
      url: this.currentHref(),
      videoId,
      currentTime: media.currentTime,
      duration: media.duration,
    };
    this.emit(event);
  };

  private readonly handleNativeSeeked = (): void => {
    if (!this.isEventForLoadedVideo()) return;
    const video = this.videoEl;
    const videoId = this.loadedVideoId;
    if (!video || !videoId) return;
    const media = this.readMediaState(video);
    const event: SeekEvent = {
      type: 'SEEK',
      at: Date.now(),
      url: this.currentHref(),
      videoId,
      currentTime: media.currentTime,
      duration: media.duration,
      isPlaying: media.isPlaying,
    };
    this.emit(event);
  };

  private readonly handleNativeRateChange = (): void => {
    // Emit a TICK right away so the engine/recorder clock picks up the new rate.
    if (!this.isEventForLoadedVideo()) return;
    this.emitTick();
  };

  private readonly handleNativeMediaMetadata = (): void => {
    this.refreshMetadata();
  };

  /* ------------------------------- Tick ---------------------------------- */

  private readMediaState(video: HTMLVideoElement | null): MediaState {
    if (!video) {
      return { currentTime: 0, duration: 0, isPlaying: false, playbackRate: 1, ended: false };
    }
    const rawTime = Number(video.currentTime);
    const currentTime = Number.isFinite(rawTime) && rawTime >= 0 ? rawTime : 0;
    const duration = readGenericDuration(video);
    const ended = video.ended === true;
    const isPlaying = video.paused !== true && !ended;
    const rawRate = Number(video.playbackRate);
    const playbackRate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1;
    return { currentTime, duration, isPlaying, playbackRate, ended };
  }

  private reconcilePlaybackState(): void {
    if (!this.isEventForLoadedVideo()) return;
    const video = this.videoEl;
    if (!video) return;
    if (video.ended === true) {
      if (!this.endedForVideo) this.handleNativeEnded();
      return;
    }
    const paused = video.paused === true;
    if (!paused && this.lastKnownPaused) {
      this.handleNativePlay();
    } else if (paused && !this.lastKnownPaused && !this.endedForVideo) {
      this.handleNativePause();
    }
  }

  private emitTick(): void {
    if (this.mode === 'audio-only' && this.loadedVideoId) {
      const event: TickEvent = {
        type: 'TICK',
        at: Date.now(),
        url: this.currentHref(),
        videoId: this.loadedVideoId,
        currentTime: 0,
        duration: 0,
        isPlaying: true,
        isAd: false,
        playbackRate: 1,
      };
      this.emit(event);
      return;
    }
    if (this.mode !== 'video' || !this.loadedVideoId || !this.videoEl) return;
    const media = this.readMediaState(this.videoEl);
    const event: TickEvent = {
      type: 'TICK',
      at: Date.now(),
      url: this.currentHref(),
      videoId: this.loadedVideoId,
      currentTime: media.currentTime,
      duration: media.duration,
      isPlaying: media.isPlaying,
      isAd: false,
      playbackRate: media.playbackRate,
    };
    this.emit(event);
  }

  private readonly handleTick = (): void => {
    if (!this.started) return;
    this.reconcile(false);
    if (this.mode === 'audio-only') {
      this.emitTick();
      return;
    }
    if (this.mode !== 'video' || !this.loadedVideoId || !this.videoEl) return;
    this.reconcilePlaybackState();
    if (this.mode !== 'video' || !this.videoEl) return;
    this.emitTick();
  };

  private emit(event: YouTubeEvent): void {
    try {
      this.emitSink(event);
    } catch (error) {
      console.warn('[Ambient Notes] Failed to emit generic video event', error);
    }
  }
}
