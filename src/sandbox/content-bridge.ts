/**
 * The sandbox's content-script half.
 *
 * It instantiates the REAL GenericObserver (the same observer the extension
 * injects into non-YouTube pages) against the real DOM of the dummy TubeLab
 * page, with a fake `location` that reports the simulated tab URL
 * (https://tubelab.demo/...). Observer events are forwarded over the shimmed
 * chrome.runtime bus to the real background Engine, and engine commands sent
 * through chrome.tabs.sendMessage are answered with real snapshots and frames.
 */
import { captureVideoFrame } from '../content/frame';
import { GenericObserver } from '../content/observers/generic';
import type { GenericObserverEnvironment, GenericObserverWindow } from '../content/observers/generic';
import { CONTENT_SCRIPT_VERSION } from '../shared/constants';
import { sandboxBridge } from './shim/bridge';

interface ContentCommandShape {
  target?: string;
  type?: string;
  observing?: boolean;
  requestId?: string;
  reason?: string;
}

export interface ContentBridgeHandle {
  observer: GenericObserver;
  dispose(): void;
}

export function installContentBridge(): ContentBridgeHandle {
  // The observer reads the "page URL" from location.href for metadata + identity.
  const fakeLocation = {
    get href(): string {
      return sandboxBridge.tab.url;
    },
  };

  const observer = new GenericObserver(
    (event) => {
      try {
        const result = chrome.runtime.sendMessage({ target: 'background', source: 'youtube', event }) as
          | Promise<unknown>
          | undefined;
        if (result && typeof result.catch === 'function') result.catch(() => undefined);
      } catch (error) {
        console.warn('[sandbox] Could not forward observer event', error);
      }
    },
    {
      document,
      window: window as unknown as GenericObserverWindow,
      location: fakeLocation,
    } as GenericObserverEnvironment,
  );

  const handleCommand = (message: unknown): unknown => {
    if (!message || typeof message !== 'object') return undefined;
    const command = message as ContentCommandShape;
    switch (command.type) {
      case 'PING_CONTENT':
        return { ok: true, contentVersion: CONTENT_SCRIPT_VERSION };
      case 'GET_CONTENT_STATE':
        return observer.getStateSnapshot();
      case 'SET_OBSERVING': {
        const observing = command.observing === true;
        try {
          if (observing) observer.start();
          else observer.stop();
        } catch (error) {
          console.warn('[sandbox] Could not toggle observer', error);
        }
        return { ok: true, observing };
      }
      case 'PLAY_VIDEO': {
        const video = observer.getActiveVideoElement();
        if (video && video.paused) {
          void video.play().catch(() => {});
        }
        return { ok: true };
      }
      case 'CAPTURE_FRAME_REQUEST': {
        const video = observer.getActiveVideoElement();
        const outcome = captureVideoFrame(video);
        return outcome.ok ? { ok: true, frame: outcome.frame } : { ok: false, error: outcome.error };
      }
      default:
        return undefined;
    }
  };

  sandboxBridge.sendToContent = handleCommand;

  return {
    observer,
    dispose(): void {
      try {
        observer.stop();
      } catch {
        // Ignore teardown failures.
      }
      if (sandboxBridge.sendToContent === handleCommand) sandboxBridge.sendToContent = null;
    },
  };
}
