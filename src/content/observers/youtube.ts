import {
  SCENE_CHANGE_COOLDOWN_MS,
  SCENE_CHANGE_THRESHOLD,
  SCENE_SAMPLE_HEIGHT,
  SCENE_SAMPLE_INTERVAL_MS,
  SCENE_SAMPLE_WIDTH,
} from '../../shared/constants';
import { formatTimestamp } from '../../shared/format';
import {
  UNKNOWN_CHANNEL_NAME,
  UNKNOWN_VIDEO_TITLE,
  type AdEndEvent,
  type AdStartEvent,
  type ContentStateSnapshot,
  type EndedEvent,
  type MetadataUpdatedEvent,
  type PauseEvent,
  type PlayEvent,
  type SceneChangedEvent,
  type SeekEvent,
  type TickEvent,
  type VideoLoadedEvent,
  type VideoMetadata,
  type VideoUnloadedEvent,
  type YouTubeEvent,
} from '../../shared/types';
import { parseYouTubeUrl } from '../../shared/youtube-url';
import {
  extractVideoMetadata,
  getPlayerVideoId,
  metadataSignature,
} from '../metadata';
import type { ContentObserver } from './types';

type EventSink = (event: YouTubeEvent) => void;

interface PendingLoad {
  videoId: string;
  startedAt: number;
  deadlineAt: number;
  attempts: number;
}

interface MediaState {
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  playbackRate: number;
  ended: boolean;
}

const TICK_INTERVAL_MS = 500;
const DOM_CHECK_INTERVAL_MS = 250;
const INITIAL_LOAD_DELAY_MS = 220;
const NAVIGATION_LOAD_DELAY_MS = 160;
const LOAD_DEADLINE_MS = 2800;
const LOAD_RETRY_MS = 140;

/**
 * YouTubeObserver is the reverse-engineered YouTube adapter.
 *
 * It deliberately treats the URL as the navigation source of truth and the
 * player/video element as the playback source of truth, reconciling them on a
 * short interval in addition to native events and YouTube's custom SPA events
 * (`yt-navigate-finish`, `yt-page-data-updated`). That catches missed events
 * across player re-mounts, Shorts swipes and playlist auto-advance.
 */
export class YouTubeObserver implements ContentObserver {
  private readonly emitSink: EventSink;

  private videoEl: HTMLVideoElement | null = null;
  private videoAbort: AbortController | null = null;

  /** The video whose VIDEO_LOADED event is active and whose media events are valid. */
  private loadedVideoId: string | null = null;
  /** Last video id the background was told about; may outlive loadedVideoId during a switch. */
  private notifiedVideoId: string | null = null;
  private loadedMetadata: VideoMetadata | null = null;
  /** Metadata of the video we just left, used to detect stale DOM during a switch. */
  private previousMetadata: VideoMetadata | null = null;
  private pendingLoad: PendingLoad | null = null;

  private loadTimer: number | null = null;
  private readonly metadataRefreshTimers = new Set<number>();
  private tickTimer: number | null = null;
  private domTimer: number | null = null;
  private mutationScheduled = false;

  private playerObserver: MutationObserver | null = null;
  private observedPlayer: HTMLElement | null = null;

  private readonly metadataCache = new Map<string, VideoMetadata>();
  private lastEmittedMetadataSig = '';
  private lastKnownHref = '';
  private lastKnownPaused = true;
  private endedForVideo = false;
  private adActive = false;
  private lastNonAdTime = 0;
  private lastNonAdDuration = 0;
  private started = false;

  // Lightweight visual-scene detector (tiny thumbnail luminance difference).
  private sceneCanvas: HTMLCanvasElement | null = null;
  private sceneContext: CanvasRenderingContext2D | null = null;
  private previousSceneSample: Uint8Array | null = null;
  private lastSceneSampleAt = 0;
  private lastSceneChangedAt = 0;
  private sceneCaptureArmed = false;
  private sceneCaptureCause: SceneChangedEvent['cause'] = 'visual';
  private sceneDetectionUnavailable = false;

  constructor(onEvent: EventSink) {
    this.emitSink = onEvent;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.lastKnownHref = location.href;

    window.addEventListener('yt-navigate-finish', this.handleNavigateFinish);
    window.addEventListener('yt-navigate-start', this.handleNavigateStart);
    document.addEventListener('yt-page-data-updated', this.handlePageDataUpdated);
    window.addEventListener('popstate', this.handlePopState);
    window.addEventListener('hashchange', this.handlePopState);
    window.addEventListener('pagehide', this.handlePageHide);

    this.previousSceneSample = null;
    this.lastSceneSampleAt = 0;
    this.lastSceneChangedAt = 0;
    if (this.loadedVideoId) this.armSceneCapture('resume');

    this.attachVideo(this.findActiveVideoElement());
    this.observePlayer();
    this.checkUrlAndDom(true);

    this.tickTimer = window.setInterval(() => this.handleTick(), TICK_INTERVAL_MS);
    this.domTimer = window.setInterval(() => this.checkUrlAndDom(false), DOM_CHECK_INTERVAL_MS);

    // Catch player re-mounts quickly without observing the whole noisy document.
    document.addEventListener('yt-player-updated', this.handlePlayerUpdated, true);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    window.removeEventListener('yt-navigate-finish', this.handleNavigateFinish);
    window.removeEventListener('yt-navigate-start', this.handleNavigateStart);
    document.removeEventListener('yt-page-data-updated', this.handlePageDataUpdated);
    window.removeEventListener('popstate', this.handlePopState);
    window.removeEventListener('hashchange', this.handlePopState);
    window.removeEventListener('pagehide', this.handlePageHide);
    document.removeEventListener('yt-player-updated', this.handlePlayerUpdated, true);
    if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
    if (this.domTimer !== null) window.clearInterval(this.domTimer);
    this.tickTimer = null;
    this.domTimer = null;
    this.pendingLoad = null;
    this.clearLoadTimer();
    this.clearMetadataRefreshTimers();
    this.playerObserver?.disconnect();
    this.playerObserver = null;
    this.observedPlayer = null;
    this.previousSceneSample = null;
    this.sceneCaptureArmed = false;
    this.detachVideo();
  }

  /** Fresh snapshot for the background's START_LISTENING validation and state. */
  getStateSnapshot(): ContentStateSnapshot {
    const parsed = parseYouTubeUrl(location.href);
    if (!parsed.isVideoPage || !parsed.videoId) {
      return {
        video: null,
        currentTime: 0,
        duration: 0,
        isPlaying: false,
        isAd: false,
        playbackRate: 1,
        capturedAt: Date.now(),
      };
    }
    const video = this.videoEl ?? this.findActiveVideoElement();
    const adShowing = this.detectAdShowing();
    const metadata = extractVideoMetadata(parsed, video, this.metadataCache);
    if (!this.videoEl && video) this.attachVideo(video);
    const state = adShowing
      ? {
          currentTime: this.lastNonAdTime,
          duration: this.lastNonAdDuration || metadata.duration,
          isPlaying: false,
          playbackRate: 1,
        }
      : this.readMediaState(video, metadata.duration);
    return {
      video: metadata,
      currentTime: Number.isFinite(state.currentTime) ? state.currentTime : 0,
      duration: Number.isFinite(state.duration) ? state.duration : metadata.duration,
      isPlaying: state.isPlaying,
      isAd: adShowing,
      playbackRate: state.playbackRate,
      capturedAt: Date.now(),
    };
  }

  getActiveVideoElement(): HTMLVideoElement | null {
    return this.videoEl ?? this.findActiveVideoElement();
  }

  /* ------------------------------ Navigation ----------------------------- */

  private readonly handleNavigateFinish = (): void => {
    this.checkUrlAndDom(true);
    this.scheduleMetadataRefresh(180);
    this.scheduleMetadataRefresh(900);
  };

  private readonly handleNavigateStart = (): void => {
    window.setTimeout(() => this.checkUrlAndDom(true), 60);
    window.setTimeout(() => this.checkUrlAndDom(true), 320);
  };

  private readonly handlePageDataUpdated = (): void => {
    this.checkUrlAndDom(false);
    this.observePlayer();
    this.scheduleMetadataRefresh(120);
    this.scheduleMetadataRefresh(600);
  };

  private readonly handlePopState = (): void => {
    this.checkUrlAndDom(true);
  };

  private readonly handlePlayerUpdated = (): void => {
    this.checkPlayerAndVideo();
    if (this.pendingLoad) this.schedulePerformLoad(40);
  };

  private readonly handlePageHide = (): void => {
    // Best-effort notification so a closing tab does not leave the engine "LISTENING".
    if (this.notifiedVideoId) {
      this.emitUnloaded();
    }
  };

  /**
   * Reconcile URL -> observer state. Called on YouTube navigation events, from
   * the DOM interval, and after URL-affecting popstate/hashchange events.
   */
  private checkUrlAndDom(navigationSignal: boolean): void {
    if (!this.started) return;
    this.checkPlayerAndVideo();

    const urlChanged = location.href !== this.lastKnownHref;
    if (urlChanged) {
      this.lastKnownHref = location.href;
      this.observePlayer();
    }

    const parsed = parseYouTubeUrl(location.href);
    if (!parsed.isVideoPage || !parsed.videoId) {
      if (this.pendingLoad) this.pendingLoad = null;
      if (this.notifiedVideoId || this.loadedVideoId) this.emitUnloaded();
      this.clearLoadTimer();
      this.clearMetadataRefreshTimers();
      return;
    }

    // Same video as the one currently observed: only refresh context metadata.
    if (this.loadedVideoId === parsed.videoId) {
      if (this.pendingLoad) {
        this.pendingLoad = null;
        this.clearLoadTimer();
      }
      if (urlChanged || navigationSignal) this.scheduleMetadataRefresh(140);
      return;
    }

    // Switching videos (or first load on this page). Native events from the
    // previous video are ignored because loadedVideoId no longer matches the URL.
    if (this.loadedVideoId && this.loadedVideoId !== parsed.videoId) {
      this.beforeVideoSwitch();
    }

    if (this.pendingLoad && this.pendingLoad.videoId !== parsed.videoId) {
      this.pendingLoad = null;
      this.clearLoadTimer();
    }

    if (!this.pendingLoad) {
      const delay = navigationSignal || urlChanged || this.notifiedVideoId !== null ? NAVIGATION_LOAD_DELAY_MS : INITIAL_LOAD_DELAY_MS;
      this.pendingLoad = {
        videoId: parsed.videoId,
        startedAt: Date.now(),
        deadlineAt: Date.now() + LOAD_DEADLINE_MS,
        attempts: 0,
      };
      this.schedulePerformLoad(delay);
    }
  }

  private beforeVideoSwitch(): void {
    // Do not emit VIDEO_UNLOADED here: the background keeps the tabCapture stream
    // alive and expects a single VIDEO_LOADED for the next video to flush the old
    // session and continue listening.
    this.previousMetadata = this.loadedMetadata;
    this.loadedVideoId = null;
    this.loadedMetadata = null;
    this.lastEmittedMetadataSig = '';
    this.adActive = false;
    this.endedForVideo = false;
    this.lastNonAdTime = 0;
    this.lastNonAdDuration = 0;
    this.previousSceneSample = null;
    this.sceneCaptureArmed = false;
    this.clearMetadataRefreshTimers();
    this.detachVideo();
    this.attachVideo(this.findActiveVideoElement());
  }

  private emitUnloaded(): void {
    this.loadedVideoId = null;
    this.notifiedVideoId = null;
    this.loadedMetadata = null;
    this.previousMetadata = null;
    this.lastEmittedMetadataSig = '';
    this.adActive = false;
    this.endedForVideo = false;
    this.pendingLoad = null;
    this.clearLoadTimer();
    this.clearMetadataRefreshTimers();
    const event: VideoUnloadedEvent = {
      type: 'VIDEO_UNLOADED',
      at: Date.now(),
      url: location.href,
      videoId: null,
    };
    this.emit(event);
  }

  /* ------------------------------ Video load ----------------------------- */

  private schedulePerformLoad(delayMs: number): void {
    this.clearLoadTimer();
    this.loadTimer = window.setTimeout(() => {
      this.loadTimer = null;
      this.attemptPerformLoad();
    }, delayMs);
  }

  private clearLoadTimer(): void {
    if (this.loadTimer !== null) {
      window.clearTimeout(this.loadTimer);
      this.loadTimer = null;
    }
  }

  private attemptPerformLoad(): void {
    if (!this.started) return;
    const pending = this.pendingLoad;
    if (!pending) return;

    const parsed = parseYouTubeUrl(location.href);
    if (!parsed.isVideoPage || parsed.videoId !== pending.videoId) {
      this.pendingLoad = null;
      return;
    }

    pending.attempts += 1;
    this.checkPlayerAndVideo();
    const video = this.videoEl ?? this.findActiveVideoElement();
    if (video && video !== this.videoEl) this.attachVideo(video);

    const now = Date.now();
    const hardDeadline = now >= pending.deadlineAt;
    const playerId = getPlayerVideoId();
    const playerReady = playerId === pending.videoId;
    const playerMismatch = playerId !== null && !playerReady;
    const metadata = extractVideoMetadata(parsed, video, this.metadataCache);
    const metadataReliable =
      metadata.title !== UNKNOWN_VIDEO_TITLE || metadata.channel !== UNKNOWN_CHANNEL_NAME;
    const domLooksStale =
      !playerReady &&
      this.previousMetadata !== null &&
      metadata.title === this.previousMetadata.title &&
      metadata.channel === this.previousMetadata.channel;

    // Wait for the player to switch videos and for the player/DOM metadata to
    // describe the new video, but never block longer than the hard deadline.
    const shouldWait =
      !hardDeadline &&
      (!video ||
        (playerMismatch && !metadataReliable) ||
        (!playerReady && (!metadataReliable || domLooksStale)) ||
        (pending.attempts < 2 && !playerReady && metadata.title === UNKNOWN_VIDEO_TITLE));

    if (shouldWait) {
      this.schedulePerformLoad(LOAD_RETRY_MS);
      return;
    }

    this.pendingLoad = null;
    this.clearLoadTimer();

    const metadataFresh = extractVideoMetadata(parsed, video, this.metadataCache);
    // At the hard deadline the DOM may still describe the previous video. Never
    // attach that stale title/channel to the new video; later metadata refreshes
    // will fill in the real values once YouTube updates the page.
    const metadataStillStale =
      domLooksStale &&
      this.previousMetadata !== null &&
      metadataFresh.title === this.previousMetadata.title &&
      metadataFresh.channel === this.previousMetadata.channel;
    const resolvedMetadata = metadataStillStale
      ? { ...metadataFresh, title: UNKNOWN_VIDEO_TITLE, channel: UNKNOWN_CHANNEL_NAME }
      : metadataFresh;
    const adShowing = this.detectAdShowing();
    const media = adShowing
      ? {
          currentTime: this.lastNonAdTime,
          duration: this.lastNonAdDuration || resolvedMetadata.duration,
          isPlaying: false,
          playbackRate: video?.playbackRate ?? 1,
          ended: false,
        }
      : this.readMediaState(video, resolvedMetadata.duration);

    this.loadedVideoId = pending.videoId;
    this.notifiedVideoId = pending.videoId;
    this.loadedMetadata = resolvedMetadata;
    this.previousMetadata = null;
    this.lastEmittedMetadataSig = metadataSignature(resolvedMetadata);
    this.metadataCache.set(pending.videoId, resolvedMetadata);
    this.lastKnownPaused = video ? video.paused || video.ended : true;
    this.endedForVideo = false;
    this.adActive = adShowing;
    this.lastNonAdTime = media.currentTime;
    this.lastNonAdDuration = media.duration || resolvedMetadata.duration;
    this.previousSceneSample = null;
    this.lastSceneSampleAt = 0;
    this.lastSceneChangedAt = 0;
    this.armSceneCapture('start');

    const loaded: VideoLoadedEvent = {
      type: 'VIDEO_LOADED',
      at: now,
      url: parsed.canonicalUrl ?? location.href,
      videoId: pending.videoId,
      video: resolvedMetadata,
      currentTime: media.currentTime,
      duration: media.duration || resolvedMetadata.duration,
      isPlaying: media.isPlaying,
      isAd: adShowing,
      playbackRate: media.playbackRate,
    };
    this.emit(loaded);

    if (adShowing) {
      const adStart: AdStartEvent = {
        type: 'AD_START',
        at: Date.now(),
        url: location.href,
        videoId: pending.videoId,
      };
      this.emit(adStart);
    }

    this.scheduleMetadataRefresh(850);
    this.scheduleMetadataRefresh(2200);
    this.scheduleMetadataRefresh(4500);
  }

  /* ------------------------------- Metadata ------------------------------ */

  private scheduleMetadataRefresh(delayMs: number): void {
    const timer = window.setTimeout(() => {
      this.metadataRefreshTimers.delete(timer);
      this.refreshMetadata();
    }, delayMs);
    this.metadataRefreshTimers.add(timer);
  }

  private clearMetadataRefreshTimers(): void {
    for (const timer of this.metadataRefreshTimers) window.clearTimeout(timer);
    this.metadataRefreshTimers.clear();
  }

  private refreshMetadata(): void {
    if (!this.started || !this.loadedVideoId) return;
    const parsed = parseYouTubeUrl(location.href);
    if (!parsed.isVideoPage || parsed.videoId !== this.loadedVideoId) return;
    if (this.adActive) return;

    const video = this.videoEl ?? this.findActiveVideoElement();
    const metadata = extractVideoMetadata(parsed, video, this.metadataCache);
    this.metadataCache.set(metadata.videoId, metadata);
    const signature = metadataSignature(metadata);
    if (signature === this.lastEmittedMetadataSig) return;

    this.lastEmittedMetadataSig = signature;
    this.loadedMetadata = metadata;
    if (metadata.duration > 0) this.lastNonAdDuration = metadata.duration;
    const event: MetadataUpdatedEvent = {
      type: 'METADATA_UPDATED',
      at: Date.now(),
      url: metadata.url,
      videoId: metadata.videoId,
      video: metadata,
      duration: metadata.duration,
    };
    this.emit(event);
  }

  /* ------------------------------- Ads ----------------------------------- */

  private detectAdShowing(): boolean {
    const player =
      document.querySelector<HTMLElement>('#movie_player') ??
      document.querySelector<HTMLElement>('.html5-video-player');
    if (!player) return false;
    if (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')) {
      return true;
    }
    const overlays = player.querySelectorAll<HTMLElement>(
      '.ytp-ad-player-overlay, .ytp-ad-player-overlay-layout, .ytp-ad-skip-button-modern, .ytp-ad-skip-button, .ytp-ad-preview-container',
    );
    for (const overlay of overlays) {
      if (overlay.getClientRects().length === 0) continue;
      const style = window.getComputedStyle(overlay);
      if (style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0') return true;
    }
    return false;
  }

  /**
   * Compare current ad state with tracked state and emit AD_START / AD_END.
   * Called on native player events, every tick, and on player class mutations.
   */
  private checkAdTransition(): void {
    const showing = this.detectAdShowing();
    if (showing === this.adActive) return;

    if (!this.loadedVideoId) {
      // During a video load, performVideoLoad owns the initial AD_START.
      this.adActive = showing;
      return;
    }

    const parsed = parseYouTubeUrl(location.href);
    const videoId = parsed.videoId === this.loadedVideoId ? this.loadedVideoId : null;
    if (!videoId) return;

    if (showing) {
      this.adActive = true;
      const event: AdStartEvent = {
        type: 'AD_START',
        at: Date.now(),
        url: location.href,
        videoId,
      };
      this.emit(event);
      return;
    }

    // Ad -> content transition.
    this.adActive = false;
    const video = this.videoEl ?? this.findActiveVideoElement();
    if (video && video !== this.videoEl) this.attachVideo(video);
    const media = this.readMediaState(video, this.loadedMetadata?.duration ?? this.lastNonAdDuration);
    this.lastNonAdTime = media.currentTime;
    this.lastNonAdDuration = media.duration || this.lastNonAdDuration;
    this.lastKnownPaused = !media.isPlaying;
    if (!this.endedForVideo) this.endedForVideo = media.ended;
    this.armSceneCapture('resume');
    const event: AdEndEvent = {
      type: 'AD_END',
      at: Date.now(),
      url: location.href,
      videoId,
      currentTime: media.currentTime,
      duration: media.duration,
      isPlaying: media.isPlaying,
    };
    this.emit(event);
    this.scheduleMetadataRefresh(220);
  }

  /* ---------------------------- Video element ---------------------------- */

  private findActiveVideoElement(): HTMLVideoElement | null {
    const selectors = [
      '#movie_player video.html5-main-video',
      '#movie_player video',
      '#shorts-player video',
      'ytd-player video.html5-main-video',
      'ytd-player video',
      '.html5-main-video',
      'video',
    ];
    for (const selector of selectors) {
      const element = document.querySelector<HTMLVideoElement>(selector);
      if (element) return element;
    }
    return null;
  }

  private checkPlayerAndVideo(): void {
    this.observePlayer();
    const video = this.findActiveVideoElement();
    if (video && video !== this.videoEl) this.attachVideo(video);
  }

  private attachVideo(video: HTMLVideoElement | null): void {
    if (video === this.videoEl) return;
    this.detachVideo();
    if (!video) return;

    this.videoEl = video;
    const abort = new AbortController();
    this.videoAbort = abort;
    const options: AddEventListenerOptions = { signal: abort.signal };

    video.addEventListener('play', this.handleNativePlay, options);
    video.addEventListener('playing', this.handleNativePlay, options);
    video.addEventListener('pause', this.handleNativePause, options);
    video.addEventListener('seeking', this.handleNativeSeeking, options);
    video.addEventListener('ended', this.handleNativeEnded, options);
    video.addEventListener('ratechange', this.handleNativeRateChange, options);
    video.addEventListener('loadedmetadata', this.handleNativeMediaMetadata, options);
    video.addEventListener('durationchange', this.handleNativeMediaMetadata, options);
    video.addEventListener('loadeddata', this.handleNativeMediaMetadata, options);

    // If we are between videos or the player re-mounted same video, let the
    // regular reconciliation notice state changes instead of guessing here.
    if (this.loadedVideoId) {
      this.lastKnownPaused = video.paused || video.ended;
    }
  }

  private detachVideo(): void {
    this.videoAbort?.abort();
    this.videoAbort = null;
    this.videoEl = null;
  }

  private observePlayer(): void {
    const player =
      document.querySelector<HTMLElement>('#movie_player') ??
      document.querySelector<HTMLElement>('#shorts-player') ??
      document.querySelector<HTMLElement>('.html5-video-player');
    if (!player || player === this.observedPlayer) return;
    this.playerObserver?.disconnect();
    this.observedPlayer = player;
    this.playerObserver = new MutationObserver(() => {
      if (this.mutationScheduled) return;
      this.mutationScheduled = true;
      window.setTimeout(() => {
        this.mutationScheduled = false;
        this.onPlayerMutation();
      }, 40);
    });
    this.playerObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
  }

  private onPlayerMutation(): void {
    if (!this.started) return;
    // A class change on the player signals ad transitions or a new player mount.
    this.checkAdTransition();
    this.checkPlayerAndVideo();
    if (this.pendingLoad) this.schedulePerformLoad(40);
  }

  /* --------------------------- Native media events ----------------------- */

  private isEventForLoadedVideo(): boolean {
    if (!this.loadedVideoId) return false;
    const parsed = parseYouTubeUrl(location.href);
    return parsed.isVideoPage && parsed.videoId === this.loadedVideoId;
  }

  private readonly handleNativePlay = (): void => {
    this.checkAdTransition();
    if (this.adActive || !this.isEventForLoadedVideo()) return;
    const video = this.videoEl;
    const videoId = this.loadedVideoId;
    if (!video || !videoId) return;
    this.endedForVideo = false;
    if (!this.lastKnownPaused) return; // play + playing fire back-to-back
    this.lastKnownPaused = false;
    const media = this.readMediaState(video, this.loadedMetadata?.duration ?? 0);
    const event: PlayEvent = {
      type: 'PLAY',
      at: Date.now(),
      url: location.href,
      videoId,
      currentTime: media.currentTime,
      duration: media.duration,
      playbackRate: media.playbackRate,
    };
    this.emit(event);
  };

  private readonly handleNativePause = (): void => {
    this.checkAdTransition();
    if (this.adActive || !this.isEventForLoadedVideo()) return;
    const video = this.videoEl;
    const videoId = this.loadedVideoId;
    if (!video || !videoId) return;
    // 'ended' fires its own event and pause may follow; do not report a pause then.
    if (this.endedForVideo || video.ended) return;
    if (this.lastKnownPaused) return;
    this.lastKnownPaused = true;
    const media = this.readMediaState(video, this.loadedMetadata?.duration ?? 0);
    const event: PauseEvent = {
      type: 'PAUSE',
      at: Date.now(),
      url: location.href,
      videoId,
      currentTime: media.currentTime,
      duration: media.duration,
      playbackRate: media.playbackRate,
    };
    this.emit(event);
  };

  private readonly handleNativeSeeking = (): void => {
    this.checkAdTransition();
    if (this.adActive || !this.isEventForLoadedVideo()) return;
    const video = this.videoEl;
    const videoId = this.loadedVideoId;
    if (!video || !videoId) return;
    const media = this.readMediaState(video, this.loadedMetadata?.duration ?? 0);
    this.lastNonAdTime = media.currentTime;
    this.armSceneCapture('seek');
    const event: SeekEvent = {
      type: 'SEEK',
      at: Date.now(),
      url: location.href,
      videoId,
      currentTime: media.currentTime,
      duration: media.duration,
      isPlaying: media.isPlaying,
    };
    this.emit(event);
  };

  private readonly handleNativeEnded = (): void => {
    this.checkAdTransition();
    if (this.adActive || !this.isEventForLoadedVideo()) return;
    if (this.endedForVideo) return;
    const videoId = this.loadedVideoId;
    if (!videoId) return;
    this.endedForVideo = true;
    this.lastKnownPaused = true;
    const video = this.videoEl;
    const media = this.readMediaState(video, this.loadedMetadata?.duration ?? 0);
    const event: EndedEvent = {
      type: 'ENDED',
      at: Date.now(),
      url: location.href,
      videoId,
      currentTime: media.currentTime,
      duration: media.duration,
    };
    this.emit(event);
  };

  private readonly handleNativeRateChange = (): void => {
    // The next TICK (<=500ms) carries playbackRate for the offscreen clock.
  };

  private readonly handleNativeMediaMetadata = (): void => {
    if (this.pendingLoad) {
      this.schedulePerformLoad(40);
      return;
    }
    this.scheduleMetadataRefresh(120);
  };

  /* ------------------------------- Tick ---------------------------------- */

  private readMediaState(video: HTMLVideoElement | null, fallbackDuration: number): MediaState {
    if (!video) {
      return { currentTime: 0, duration: fallbackDuration, isPlaying: false, playbackRate: 1, ended: false };
    }
    const currentTime = Number.isFinite(video.currentTime) && video.currentTime >= 0 ? video.currentTime : 0;
    const rawDuration = video.duration;
    const duration =
      Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : Math.max(0, fallbackDuration);
    const ended = video.ended;
    const isPlaying = !video.paused && !ended && video.readyState >= 2;
    const playbackRate = Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1;
    return { currentTime, duration, isPlaying, playbackRate, ended };
  }

  private reconcilePlaybackState(): void {
    const video = this.videoEl;
    if (!video || !this.isEventForLoadedVideo()) return;

    if (video.ended) {
      if (!this.endedForVideo) this.handleNativeEnded();
      return;
    }
    const paused = video.paused;
    if (!paused && this.lastKnownPaused) {
      this.handleNativePlay();
    } else if (paused && !this.lastKnownPaused && !this.endedForVideo) {
      this.handleNativePause();
    }
  }

  private handleTick(): void {
    if (!this.started) return;
    this.checkAdTransition();
    if (!this.loadedVideoId || !this.isEventForLoadedVideo()) return;

    const video = this.videoEl;
    if (this.adActive) {
      const event: TickEvent = {
        type: 'TICK',
        at: Date.now(),
        url: location.href,
        videoId: this.loadedVideoId,
        currentTime: this.lastNonAdTime,
        duration: this.lastNonAdDuration,
        isPlaying: false,
        isAd: true,
        playbackRate: 1,
      };
      this.emit(event);
      return;
    }

    this.reconcilePlaybackState();
    if (!this.loadedVideoId) return;
    const media = this.readMediaState(video, this.loadedMetadata?.duration ?? this.lastNonAdDuration);
    if (media.currentTime > 0 || media.duration > 0) this.lastNonAdTime = media.currentTime;
    if (media.duration > 0) this.lastNonAdDuration = media.duration;

    const event: TickEvent = {
      type: 'TICK',
      at: Date.now(),
      url: location.href,
      videoId: this.loadedVideoId,
      currentTime: media.currentTime,
      duration: media.duration,
      isPlaying: media.isPlaying,
      isAd: false,
      playbackRate: media.playbackRate,
    };
    this.emit(event);
    this.detectSceneChange(video, media.currentTime, media.isPlaying);
  }

  /* ----------------------------- Scene changes --------------------------- */

  private armSceneCapture(cause: SceneChangedEvent['cause']): void {
    this.previousSceneSample = null;
    this.sceneCaptureArmed = true;
    this.sceneCaptureCause = cause;
  }

  /**
   * Draws the video into a 48×27 canvas at most once per ~0.9s and compares
   * luminance. It is deliberately cheap and failure-tolerant: if the canvas is
   * tainted/unavailable, scene detection disables itself and periodic sampling
   * in the background still covers the video.
   */
  private detectSceneChange(video: HTMLVideoElement | null, currentTime: number, isPlaying: boolean): void {
    if (!video || !isPlaying || this.sceneDetectionUnavailable || !this.loadedVideoId) return;
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
    const now = Date.now();
    if (now - this.lastSceneSampleAt < SCENE_SAMPLE_INTERVAL_MS) return;

    try {
      if (!this.sceneCanvas || !this.sceneContext) {
        const canvas = document.createElement('canvas');
        canvas.width = SCENE_SAMPLE_WIDTH;
        canvas.height = SCENE_SAMPLE_HEIGHT;
        const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        if (!context) {
          this.sceneDetectionUnavailable = true;
          return;
        }
        this.sceneCanvas = canvas;
        this.sceneContext = context;
      }
      this.lastSceneSampleAt = now;
      const { width, height } = this.sceneCanvas;
      this.sceneContext.drawImage(video, 0, 0, width, height);
      const pixels = this.sceneContext.getImageData(0, 0, width, height).data;
      const sample = new Uint8Array(width * height);
      for (let i = 0, p = 0; i < sample.length; i += 1, p += 4) {
        // Integer approximation of Rec. 601 luma; plenty for a coarse difference.
        sample[i] = (pixels[p] * 77 + pixels[p + 1] * 150 + pixels[p + 2] * 29) >> 8;
      }

      const previous = this.previousSceneSample;
      this.previousSceneSample = sample;
      let difference = 1;
      if (previous && previous.length === sample.length) {
        let total = 0;
        for (let i = 0; i < sample.length; i += 1) {
          total += Math.abs((sample[i] ?? 0) - (previous[i] ?? 0));
        }
        difference = total / (sample.length * 255);
      }

      const forced = this.sceneCaptureArmed;
      const visualChange = previous !== null && difference >= SCENE_CHANGE_THRESHOLD;
      if (!forced && !visualChange) return;
      this.sceneCaptureArmed = false;
      if (now - this.lastSceneChangedAt < SCENE_CHANGE_COOLDOWN_MS) return;
      this.lastSceneChangedAt = now;

      const event: SceneChangedEvent = {
        type: 'SCENE_CHANGED',
        at: now,
        url: location.href,
        videoId: this.loadedVideoId,
        currentTime,
        difference: Math.round(difference * 10000) / 10000,
        cause: forced ? this.sceneCaptureCause : 'visual',
      };
      this.emit(event);
    } catch {
      // Tainted canvas or a decoder hiccup: stop sampling visuals for this page
      // and let the background's periodic capture cover the video.
      this.sceneDetectionUnavailable = true;
      this.previousSceneSample = null;
      this.sceneCaptureArmed = false;
    }
  }

  private emit(event: YouTubeEvent): void {
    try {
      this.emitSink(event);
    } catch (error) {
      console.warn('[Ambient Notes] Failed to emit YouTube event', formatTimestamp(Date.now() / 1000), error);
    }
  }
}
