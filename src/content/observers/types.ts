import type { ContentStateSnapshot, YouTubeEvent } from '../../shared/types';

/** Callback the content runtime provides to stream normalized playback events. */
export type EventSink = (event: YouTubeEvent) => void;

/**
 * Site observer contract. Every observer normalizes its site's player into the
 * engine's YouTubeEvent stream and synchronous state snapshots. YouTube has a
 * bespoke adapter; every other HTTP(S) page uses GenericObserver.
 */
export interface ContentObserver {
  start(): void;
  stop(): void;
  getStateSnapshot(): ContentStateSnapshot;
  getActiveVideoElement(): HTMLVideoElement | null;
}
