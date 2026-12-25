import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GENERIC_TICK_INTERVAL_MS,
  GENERIC_VIDEO_MIN_AREA,
  GenericObserver,
  chooseMainVideo,
  deriveGenericVideoId,
  extractGenericAudioOnlyMetadata,
  extractGenericMetadata,
  type GenericObserverEnvironment,
} from '../src/content/observers/generic';
import type {
  EndedEvent,
  MetadataUpdatedEvent,
  PauseEvent,
  PlayEvent,
  SeekEvent,
  TickEvent,
  VideoLoadedEvent,
  VideoUnloadedEvent,
  YouTubeEvent,
} from '../src/shared/types';

/* -------------------------------------------------------------------------- */
/* Fakes (no jsdom in the node test environment)                              */
/* -------------------------------------------------------------------------- */

interface FakeStyle {
  display: string;
  visibility: string;
  opacity: string;
}

interface FakeVideoOptions {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  paused?: boolean;
  ended?: boolean;
  currentTime?: number;
  duration?: number;
  playbackRate?: number;
  readyState?: number;
  display?: string;
  visibility?: string;
  opacity?: string;
  connected?: boolean;
}

interface FakeVideo {
  paused: boolean;
  ended: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
  readyState: number;
  isConnected: boolean;
  ownerDocument: { defaultView: { getComputedStyle: (element: unknown) => FakeStyle } };
  getBoundingClientRect: () => {
    left: number;
    top: number;
    width: number;
    height: number;
    right: number;
    bottom: number;
  };
  addEventListener: (type: string, handler: () => void) => void;
  removeEventListener: (type: string, handler: () => void) => void;
  dispatch: (type: string) => void;
  listenerCount: (type: string) => number;
}

function createFakeVideo(options: FakeVideoOptions = {}): FakeVideo {
  const listeners = new Map<string, Set<() => void>>();
  const style: FakeStyle = {
    display: options.display ?? 'block',
    visibility: options.visibility ?? 'visible',
    opacity: options.opacity ?? '1',
  };
  const left = options.left ?? 0;
  const top = options.top ?? 0;
  const width = options.width ?? 640;
  const height = options.height ?? 360;
  const video: FakeVideo = {
    paused: options.paused ?? true,
    ended: options.ended ?? false,
    currentTime: options.currentTime ?? 0,
    duration: options.duration ?? 300,
    playbackRate: options.playbackRate ?? 1,
    readyState: options.readyState ?? 4,
    isConnected: options.connected ?? true,
    ownerDocument: {
      defaultView: {
        getComputedStyle: () => style,
      },
    },
    getBoundingClientRect: () => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    }),
    addEventListener: (type, handler) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(handler);
    },
    removeEventListener: (type, handler) => {
      listeners.get(type)?.delete(handler);
    },
    dispatch: (type) => {
      for (const handler of [...(listeners.get(type) ?? [])]) handler();
    },
    listenerCount: (type) => listeners.get(type)?.size ?? 0,
  };
  return video;
}

interface FakeDocument {
  title: string;
  videos: FakeVideo[];
  querySelectorAll: (selector: string) => unknown[];
  querySelector: (selector: string) => { content: string } | null;
}

function createFakeDocument(options: { title?: string; metas?: Record<string, string>; videos?: FakeVideo[] } = {}): FakeDocument {
  const metas = options.metas ?? {};
  const doc: FakeDocument = {
    title: options.title ?? '',
    videos: options.videos ?? [],
    querySelectorAll: (selector: string) => (selector === 'video' ? doc.videos : []),
    querySelector: (selector: string) => {
      const match = /^meta\[(property|name)="([^"]+)"\]$/.exec(selector.trim());
      if (!match) return null;
      const content = metas[`${match[1]}:${match[2]}`];
      return content === undefined ? null : { content };
    },
  };
  return doc;
}

interface FakeWindow {
  innerWidth: number;
  innerHeight: number;
  setInterval: (handler: () => void, timeout?: number) => unknown;
  clearInterval: (id: unknown) => void;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  getComputedStyle: (element: unknown) => FakeStyle;
  dispatch: (type: string) => void;
  listenerCount: (type: string) => number;
}

function createFakeWindow(): FakeWindow {
  const listeners = new Map<string, Set<() => void>>();
  const win: FakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    setInterval: (handler, timeout) => setInterval(handler, timeout),
    clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
    addEventListener: (type, listener) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener: (type, listener) => {
      listeners.get(type)?.delete(listener);
    },
    getComputedStyle: (element) => (element as FakeVideo).ownerDocument.defaultView.getComputedStyle(element),
    dispatch: (type) => {
      for (const listener of [...(listeners.get(type) ?? [])]) listener();
    },
    listenerCount: (type) => listeners.get(type)?.size ?? 0,
  };
  return win;
}

function createHarness(options: { title?: string; metas?: Record<string, string>; videos?: FakeVideo[]; href?: string } = {}) {
  const events: YouTubeEvent[] = [];
  const doc = createFakeDocument({ title: options.title, metas: options.metas, videos: options.videos ?? [] });
  const win = createFakeWindow();
  const location = { href: options.href ?? 'https://course.example/lesson/1' };
  const observer = new GenericObserver((event) => events.push(event), {
    document: doc as unknown as Document,
    window: win as unknown as GenericObserverEnvironment['window'],
    location,
  });
  return { events, doc, win, location, observer };
}

function eventsOfType<E extends YouTubeEvent>(events: YouTubeEvent[], type: E['type']): E[] {
  return events.filter((event): event is E => event.type === type);
}

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                               */
/* -------------------------------------------------------------------------- */

describe('deriveGenericVideoId', () => {
  it('is stable across reloads and ignores hashes and tracking params', () => {
    const base = deriveGenericVideoId('https://course.example/lesson/1?id=42');
    expect(base).toMatch(/^web_[0-9a-z]+$/);
    expect(deriveGenericVideoId('https://course.example/lesson/1?id=42')).toBe(base);
    expect(deriveGenericVideoId('https://course.example/lesson/1?id=42#transcript')).toBe(base);
    expect(
      deriveGenericVideoId(
        'https://course.example/lesson/1?id=42&utm_source=newsletter&utm_medium=email&fbclid=abc&gclid=def&dclid=1&msclkid=2&mc_cid=3&mc_eid=4&igshid=5&si=6&ref=7&ref_src=8&ref_url=9#section',
      ),
    ).toBe(base);
    // Query param order does not matter for identity.
    expect(deriveGenericVideoId('https://course.example/lesson/1?b=2&a=1')).toBe(
      deriveGenericVideoId('https://course.example/lesson/1?a=1&b=2'),
    );
  });

  it('is distinct per path and per meaningful query', () => {
    const a = deriveGenericVideoId('https://course.example/lesson/1');
    const b = deriveGenericVideoId('https://course.example/lesson/2');
    const c = deriveGenericVideoId('https://course.example/lesson/1?part=2');
    const d = deriveGenericVideoId('https://other.example/lesson/1');
    expect(new Set([a, b, c, d]).size).toBe(4);
  });
});

describe('chooseMainVideo', () => {
  it('selects the biggest visible video and ignores thumbnails, hidden and zero-size videos', () => {
    const thumbnail = createFakeVideo({ width: 120, height: 68 });
    const hiddenBig = createFakeVideo({ width: 1920, height: 1080, display: 'none' });
    const invisibleBig = createFakeVideo({ width: 1920, height: 1080, visibility: 'hidden' });
    const transparentBig = createFakeVideo({ width: 1920, height: 1080, opacity: '0' });
    const zero = createFakeVideo({ width: 0, height: 0 });
    const collapse = createFakeVideo({ width: 1920, height: 1080, visibility: 'collapse' });
    const main = createFakeVideo({ width: 1280, height: 720 });
    const medium = createFakeVideo({ width: 640, height: 360 });

    const chosen = chooseMainVideo(
      [thumbnail, hiddenBig, invisibleBig, transparentBig, zero, collapse, medium, main] as unknown as ArrayLike<HTMLVideoElement>,
      { width: 1280, height: 720 },
    );
    expect(chosen).toBe(main);

    // 160x90 is exactly the minimum area; anything smaller is excluded.
    expect(chosen).toBeTruthy();
    expect(GENERIC_VIDEO_MIN_AREA).toBe(160 * 90);
    const tiny = createFakeVideo({ width: 159, height: 90 });
    expect(chooseMainVideo([tiny] as unknown as ArrayLike<HTMLVideoElement>)).toBeNull();
    expect(chooseMainVideo([] as unknown as ArrayLike<HTMLVideoElement>)).toBeNull();
  });

  it('keeps a scrolled-away playing video over a smaller in-viewport one', () => {
    const scrolledAway = createFakeVideo({ width: 1280, height: 720, top: 5000, paused: false });
    const inView = createFakeVideo({ width: 640, height: 360, top: 0, paused: true });
    expect(
      chooseMainVideo([inView, scrolledAway] as unknown as ArrayLike<HTMLVideoElement>, { width: 1280, height: 720 }),
    ).toBe(scrolledAway);
  });

  it('tie-breaks equal areas by in-viewport overlap, then playing state, then readyState', () => {
    const offscreen = createFakeVideo({ width: 800, height: 450, left: 4000, top: 0 });
    const inView = createFakeVideo({ width: 800, height: 450, left: 100, top: 50 });
    expect(
      chooseMainVideo([offscreen, inView] as unknown as ArrayLike<HTMLVideoElement>, { width: 1280, height: 720 }),
    ).toBe(inView);

    const paused = createFakeVideo({ width: 800, height: 450, left: 0, top: 0, paused: true });
    const playing = createFakeVideo({ width: 800, height: 450, left: 0, top: 0, paused: false });
    expect(
      chooseMainVideo([paused, playing] as unknown as ArrayLike<HTMLVideoElement>, { width: 1280, height: 720 }),
    ).toBe(playing);

    const lowReady = createFakeVideo({ width: 800, height: 450, paused: true, readyState: 1 });
    const highReady = createFakeVideo({ width: 800, height: 450, paused: true, readyState: 4 });
    expect(
      chooseMainVideo([lowReady, highReady] as unknown as ArrayLike<HTMLVideoElement>, { width: 1280, height: 720 }),
    ).toBe(highReady);
  });
});

describe('extractGenericMetadata', () => {
  it('extracts page metadata as a standalone generic video', () => {
    const doc = createFakeDocument({
      title: '  Lesson\n  One   — Intro ',
      metas: { 'property:og:site_name': 'Course Site', 'name:description': '  A short\n description  ' },
    });
    const video = createFakeVideo({ duration: 400 });
    const href = 'https://course.example/lesson/1?utm_source=x';
    const metadata = extractGenericMetadata(video as unknown as HTMLVideoElement, doc as unknown as Document, href);

    expect(metadata.videoId).toBe(deriveGenericVideoId(href));
    expect(metadata.title).toBe('Lesson One — Intro');
    expect(metadata.channel).toBe('Course Site');
    expect(metadata.url).toBe(href);
    expect(metadata.duration).toBe(400);
    expect(metadata.playlistId).toBeNull();
    expect(metadata.playlistTitle).toBeNull();
    expect(metadata.playlistIndex).toBeNull();
    expect(metadata.description).toBe('A short description');
    expect(metadata.chapters).toEqual([]);
    expect(metadata.source).toBe('unknown');
    expect(metadata.sourceType).toBe('generic');
  });

  it('falls back to og/twitter titles, hostname channel and clamps values', () => {
    const noTitle = createFakeDocument({ metas: { 'name:twitter:title': 'Twitter Title' } });
    const meta1 = extractGenericMetadata(null, noTitle as unknown as Document, 'https://www.example.org/watch?id=1');
    expect(meta1.title).toBe('Twitter Title');
    expect(meta1.channel).toBe('example.org');

    const nothing = createFakeDocument({});
    const meta2 = extractGenericMetadata(null, nothing as unknown as Document, 'https://www.example.org/watch');
    expect(meta2.title).toBe('Untitled video');
    expect(meta2.channel).toBe('example.org');

    const noHost = createFakeDocument({ title: 'Offline', metas: { 'name:application-name': 'App Name' } });
    const meta3 = extractGenericMetadata(null, noHost as unknown as Document, 'not a url');
    expect(meta3.channel).toBe('App Name');
    const meta4 = extractGenericMetadata(null, nothing as unknown as Document, 'not a url');
    expect(meta4.channel).toBe('Unknown site');

    const longTitle = 'x'.repeat(500);
    const longDescription = 'y'.repeat(5000);
    const longDoc = createFakeDocument({ title: longTitle, metas: { 'property:og:description': longDescription } });
    const longMeta = extractGenericMetadata(null, longDoc as unknown as Document, 'https://example.org/x');
    expect(longMeta.title).toHaveLength(300);
    expect(longMeta.description).toHaveLength(2000);

    // Missing / non-finite / huge durations.
    const nanVideo = createFakeVideo({ duration: Number.NaN });
    expect(extractGenericMetadata(nanVideo as unknown as HTMLVideoElement, nothing as unknown as Document, 'https://example.org/x').duration).toBe(0);
    const infiniteVideo = createFakeVideo({ duration: Number.POSITIVE_INFINITY });
    expect(extractGenericMetadata(infiniteVideo as unknown as HTMLVideoElement, nothing as unknown as Document, 'https://example.org/x').duration).toBe(0);
    const hugeVideo = createFakeVideo({ duration: 100_000 });
    expect(extractGenericMetadata(hugeVideo as unknown as HTMLVideoElement, nothing as unknown as Document, 'https://example.org/x').duration).toBe(86_400);
  });

  it('builds synthetic audio-only metadata with duration 0', () => {
    const doc = createFakeDocument({ title: 'Podcast Episode 4', metas: { 'property:og:site_name': 'Podcast Site' } });
    const href = 'https://podcast.example/ep/4';
    const metadata = extractGenericAudioOnlyMetadata(doc as unknown as Document, href);
    expect(metadata.sourceType).toBe('audio-only');
    expect(metadata.duration).toBe(0);
    expect(metadata.title).toBe('Podcast Episode 4');
    expect(metadata.channel).toBe('Podcast Site');
    expect(metadata.videoId).toBe(deriveGenericVideoId(href));
    expect(metadata.playlistId).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* GenericObserver                                                            */
/* -------------------------------------------------------------------------- */

describe('GenericObserver', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits VIDEO_LOADED on start and normalizes native media events', () => {
    const video = createFakeVideo({ width: 1280, height: 720, paused: true, currentTime: 12, duration: 300 });
    const h = createHarness({
      title: 'Course Lesson',
      metas: { 'property:og:site_name': 'Course Site' },
      videos: [video],
    });
    const { observer, events, location } = h;

    observer.start();
    observer.start(); // idempotent

    const loadedEvents = eventsOfType<VideoLoadedEvent>(events, 'VIDEO_LOADED');
    expect(loadedEvents).toHaveLength(1);
    const loaded = loadedEvents[0] as VideoLoadedEvent;
    expect(loaded.videoId).toBe(deriveGenericVideoId(location.href));
    expect(loaded.video.title).toBe('Course Lesson');
    expect(loaded.video.channel).toBe('Course Site');
    expect(loaded.video.sourceType).toBe('generic');
    expect(loaded.video.playlistId).toBeNull();
    expect(loaded.isPlaying).toBe(false);
    expect(loaded.currentTime).toBe(12);
    expect(loaded.duration).toBe(300);

    // play + playing back-to-back produce one PLAY.
    video.paused = false;
    video.currentTime = 13;
    video.dispatch('play');
    video.dispatch('playing');
    const plays = eventsOfType<PlayEvent>(events, 'PLAY');
    expect(plays).toHaveLength(1);
    expect(plays[0]?.currentTime).toBe(13);
    expect(plays[0]?.playbackRate).toBe(1);

    // 500ms interval emits a TICK.
    vi.advanceTimersByTime(GENERIC_TICK_INTERVAL_MS);
    const ticksAfterPlay = eventsOfType<TickEvent>(events, 'TICK');
    expect(ticksAfterPlay.length).toBeGreaterThanOrEqual(1);
    const tick = ticksAfterPlay[ticksAfterPlay.length - 1] as TickEvent;
    expect(tick.isPlaying).toBe(true);
    expect(tick.isAd).toBe(false);
    expect(tick.currentTime).toBe(13);
    expect(tick.duration).toBe(300);

    // pause
    video.paused = true;
    video.currentTime = 20;
    video.dispatch('pause');
    const pauses = eventsOfType<PauseEvent>(events, 'PAUSE');
    expect(pauses).toHaveLength(1);
    expect(pauses[0]?.currentTime).toBe(20);

    // seeked carries isPlaying
    video.currentTime = 45;
    video.dispatch('seeked');
    const seeks = eventsOfType<SeekEvent>(events, 'SEEK');
    expect(seeks).toHaveLength(1);
    expect(seeks[0]?.currentTime).toBe(45);
    expect(seeks[0]?.isPlaying).toBe(false);

    // ratechange emits a TICK immediately with the new rate.
    const tickCountBeforeRate = eventsOfType<TickEvent>(events, 'TICK').length;
    video.playbackRate = 1.5;
    video.dispatch('ratechange');
    const ticksAfterRate = eventsOfType<TickEvent>(events, 'TICK');
    expect(ticksAfterRate.length).toBe(tickCountBeforeRate + 1);
    expect(ticksAfterRate[ticksAfterRate.length - 1]?.playbackRate).toBe(1.5);

    // ended, plus a trailing pause that must be ignored.
    video.ended = true;
    video.paused = true;
    video.currentTime = 300;
    video.dispatch('ended');
    video.dispatch('pause');
    const ended = eventsOfType<EndedEvent>(events, 'ENDED');
    expect(ended).toHaveLength(1);
    expect(ended[0]?.currentTime).toBe(300);
    expect(eventsOfType<PauseEvent>(events, 'PAUSE')).toHaveLength(1);
    expect(events.some((event) => event.type === 'AD_START')).toBe(false);

    observer.stop();
  });

  it('emits METADATA_UPDATED when the page title or metadata changes', () => {
    const video = createFakeVideo({ paused: true, duration: 300 });
    const h = createHarness({ title: 'Initial Title', videos: [video] });
    h.observer.start();
    expect(eventsOfType<VideoLoadedEvent>(h.events, 'VIDEO_LOADED')).toHaveLength(1);

    h.doc.title = 'Updated Title';
    vi.advanceTimersByTime(GENERIC_TICK_INTERVAL_MS);
    const updates = eventsOfType<MetadataUpdatedEvent>(h.events, 'METADATA_UPDATED');
    expect(updates.length).toBeGreaterThanOrEqual(1);
    expect(updates[updates.length - 1]?.video.title).toBe('Updated Title');

    h.observer.stop();
  });

  it('emits VIDEO_LOADED for a new video on URL change and VIDEO_UNLOADED when the video disappears', () => {
    const first = createFakeVideo({ width: 1280, height: 720, paused: true });
    const h = createHarness({ title: 'Lesson One', videos: [first] });
    const { observer, events, doc, win, location } = h;
    observer.start();
    expect(eventsOfType<VideoLoadedEvent>(events, 'VIDEO_LOADED')[0]?.videoId).toBe(deriveGenericVideoId(location.href));

    // URL change + new <video> element → new VIDEO_LOADED with the new id.
    location.href = 'https://course.example/lesson/2';
    const second = createFakeVideo({ width: 1280, height: 720, paused: false, currentTime: 0, duration: 120 });
    doc.videos.splice(0, doc.videos.length, second);
    doc.title = 'Lesson Two';
    win.dispatch('popstate');

    const loadedAfterNav = eventsOfType<VideoLoadedEvent>(events, 'VIDEO_LOADED');
    expect(loadedAfterNav).toHaveLength(2);
    const secondLoad = loadedAfterNav[1] as VideoLoadedEvent;
    expect(secondLoad.videoId).toBe(deriveGenericVideoId('https://course.example/lesson/2'));
    expect(secondLoad.video.title).toBe('Lesson Two');
    expect(secondLoad.video.url).toBe('https://course.example/lesson/2');
    expect(secondLoad.isPlaying).toBe(true);
    // Old element listeners were detached, new ones attached.
    expect(first.listenerCount('play')).toBe(0);
    expect(second.listenerCount('play')).toBe(1);

    // Removing the video reports VIDEO_UNLOADED once and then stays quiet.
    doc.videos.splice(0, doc.videos.length);
    vi.advanceTimersByTime(GENERIC_TICK_INTERVAL_MS);
    const unloaded = eventsOfType<VideoUnloadedEvent>(events, 'VIDEO_UNLOADED');
    expect(unloaded).toHaveLength(1);
    expect(unloaded[0]?.videoId).toBeNull();

    const countAfterUnload = events.length;
    vi.advanceTimersByTime(GENERIC_TICK_INTERVAL_MS * 4);
    expect(events.length).toBe(countAfterUnload);

    // getStateSnapshot without a video still describes an audio-only source.
    const snapshot = observer.getStateSnapshot();
    expect(snapshot.video?.sourceType).toBe('audio-only');
    expect(snapshot.isPlaying).toBe(true);

    observer.stop();
  });

  it('supports audio-only pages and switches to a real video when one appears', () => {
    const h = createHarness({
      title: 'Podcast Episode 4',
      metas: { 'property:og:site_name': 'Podcast Site' },
      videos: [],
    });
    const { observer, events, doc, location } = h;
    observer.start();

    const loaded = eventsOfType<VideoLoadedEvent>(events, 'VIDEO_LOADED');
    expect(loaded).toHaveLength(1);
    const audioOnly = loaded[0] as VideoLoadedEvent;
    expect(audioOnly.video.sourceType).toBe('audio-only');
    expect(audioOnly.video.duration).toBe(0);
    expect(audioOnly.video.title).toBe('Podcast Episode 4');
    expect(audioOnly.video.channel).toBe('Podcast Site');
    expect(audioOnly.video.playlistId).toBeNull();
    expect(audioOnly.isPlaying).toBe(true);
    expect(audioOnly.playbackRate).toBe(1);
    expect(audioOnly.isAd).toBe(false);
    expect(observer.getActiveVideoElement()).toBeNull();

    const snapshot = observer.getStateSnapshot();
    expect(snapshot.video?.sourceType).toBe('audio-only');
    expect(snapshot.video?.videoId).toBe(deriveGenericVideoId(location.href));
    expect(snapshot.currentTime).toBe(0);
    expect(snapshot.duration).toBe(0);
    expect(snapshot.isPlaying).toBe(true);
    expect(snapshot.isAd).toBe(false);
    expect(snapshot.playbackRate).toBe(1);

    vi.advanceTimersByTime(GENERIC_TICK_INTERVAL_MS);
    const ticks = eventsOfType<TickEvent>(events, 'TICK');
    expect(ticks.length).toBeGreaterThanOrEqual(1);
    expect(ticks[ticks.length - 1]?.isPlaying).toBe(true);
    expect(ticks[ticks.length - 1]?.isAd).toBe(false);
    expect(events.some((event) => event.type === 'VIDEO_UNLOADED' || event.type === 'AD_START')).toBe(false);

    // A real <video> appears later: switch to it with generic metadata.
    const video = createFakeVideo({ width: 1280, height: 720, paused: true, currentTime: 3, duration: 100 });
    doc.videos.push(video);
    vi.advanceTimersByTime(GENERIC_TICK_INTERVAL_MS);

    const loadedAfter = eventsOfType<VideoLoadedEvent>(events, 'VIDEO_LOADED');
    expect(loadedAfter).toHaveLength(2);
    const realLoad = loadedAfter[1] as VideoLoadedEvent;
    expect(realLoad.video.sourceType).toBe('generic');
    expect(realLoad.video.duration).toBe(100);
    expect(observer.getActiveVideoElement()).toBe(video as unknown as HTMLVideoElement);

    vi.advanceTimersByTime(GENERIC_TICK_INTERVAL_MS);
    const lastTick = eventsOfType<TickEvent>(events, 'TICK').at(-1) as TickEvent;
    expect(lastTick.duration).toBe(100);
    expect(lastTick.isPlaying).toBe(false);

    observer.stop();
  });

  it('returns media state from getStateSnapshot with a video', () => {
    const video = createFakeVideo({
      paused: false,
      ended: false,
      currentTime: 25,
      duration: 120,
      playbackRate: 1.25,
    });
    const h = createHarness({ title: 'Snapshot Lesson', videos: [video] });
    h.observer.start();

    const snapshot = h.observer.getStateSnapshot();
    expect(snapshot.video?.sourceType).toBe('generic');
    expect(snapshot.video?.title).toBe('Snapshot Lesson');
    expect(snapshot.video?.duration).toBe(120);
    expect(snapshot.currentTime).toBe(25);
    expect(snapshot.duration).toBe(120);
    expect(snapshot.isPlaying).toBe(true);
    expect(snapshot.isAd).toBe(false);
    expect(snapshot.playbackRate).toBe(1.25);
    expect(h.observer.getActiveVideoElement()).toBe(video as unknown as HTMLVideoElement);

    h.observer.stop();
  });

  it('clears its interval and listeners on stop, emits VIDEO_UNLOADED on pagehide, and re-emits on restart', () => {
    const video = createFakeVideo({ paused: true });
    const h = createHarness({ title: 'Lifecycle Lesson', videos: [video] });
    const { observer, events, win } = h;
    observer.start();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    observer.stop();
    observer.stop(); // idempotent
    expect(vi.getTimerCount()).toBe(0);
    expect(win.listenerCount('popstate')).toBe(0);
    expect(win.listenerCount('hashchange')).toBe(0);
    expect(win.listenerCount('pagehide')).toBe(0);
    expect(video.listenerCount('play')).toBe(0);

    const countAfterStop = events.length;
    vi.advanceTimersByTime(GENERIC_TICK_INTERVAL_MS * 4);
    expect(events.length).toBe(countAfterStop);

    // Restart re-emits VIDEO_LOADED (engine treats duplicate id as metadata update).
    observer.start();
    expect(eventsOfType<VideoLoadedEvent>(events, 'VIDEO_LOADED')).toHaveLength(2);

    win.dispatch('pagehide');
    const unloaded = eventsOfType<VideoUnloadedEvent>(events, 'VIDEO_UNLOADED');
    expect(unloaded).toHaveLength(1);
    expect(unloaded[0]?.videoId).toBeNull();
    expect(video.listenerCount('play')).toBe(0);

    observer.stop();
  });

  it('reconciles missed play/pause state on the tick interval', () => {
    const video = createFakeVideo({ paused: true, currentTime: 0, duration: 60 });
    const h = createHarness({ title: 'Reconcile Lesson', videos: [video] });
    h.observer.start();

    // Playback starts without a native 'play' event.
    video.paused = false;
    video.currentTime = 2;
    vi.advanceTimersByTime(GENERIC_TICK_INTERVAL_MS);
    expect(eventsOfType<PlayEvent>(h.events, 'PLAY')).toHaveLength(1);

    // Playback pauses without a native 'pause' event.
    video.paused = true;
    video.currentTime = 4;
    vi.advanceTimersByTime(GENERIC_TICK_INTERVAL_MS);
    expect(eventsOfType<PauseEvent>(h.events, 'PAUSE')).toHaveLength(1);

    h.observer.stop();
  });
});
