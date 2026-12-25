import { isYouTubeHost } from '../../shared/youtube-url';
import { GenericObserver } from './generic';
import type { ContentObserver, EventSink } from './types';
import { YouTubeObserver } from './youtube';

export type { ContentObserver, EventSink } from './types';
export { YouTubeObserver } from './youtube';
export {
  GENERIC_DESCRIPTION_MAX_LENGTH,
  GENERIC_MAX_DURATION_SECONDS,
  GENERIC_TICK_INTERVAL_MS,
  GENERIC_TITLE_MAX_LENGTH,
  GENERIC_VIDEO_MIN_AREA,
  GENERIC_VIDEO_MIN_HEIGHT,
  GENERIC_VIDEO_MIN_WIDTH,
  GenericObserver,
  chooseMainVideo,
  deriveGenericVideoId,
  extractGenericAudioOnlyMetadata,
  extractGenericMetadata,
  normalizeGenericUrl,
} from './generic';
export type { GenericObserverEnvironment, GenericObserverWindow, GenericViewport } from './generic';

/**
 * Pick the site observer for a page URL. YouTube hosts (http/https) get the
 * bespoke YouTube adapter; every other page gets the generic <video> observer.
 */
export function createObserver(emit: EventSink, href?: string): ContentObserver {
  const rawHref = typeof href === 'string' ? href : typeof location !== 'undefined' ? location.href : '';
  try {
    const url = new URL(rawHref);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && isYouTubeHost(url.hostname)) {
      return new YouTubeObserver(emit);
    }
  } catch {
    // Unparseable URL: fall through to the generic observer.
  }
  return new GenericObserver(emit);
}
