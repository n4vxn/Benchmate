import { CONTENT_SCRIPT_VERSION } from '../shared/constants';
import type {
  ContentCommandResponse,
  CaptureFrameRequestCommand,
  FrameResultResponse,
  YouTubeEvent,
  YouTubeEventMessage,
} from '../shared/types';
import { captureVideoFrame } from './frame';
import { createObserver, type ContentObserver } from './observers';

declare global {
  interface Window {
    __ambientNotesObserver?: ContentObserver;
  }
}

/**
 * Content script entry point (bundled as an IIFE by vite.content.config.ts).
 * A window-level guard keeps a second injection from installing duplicate
 * listeners (for example after an extension reload or manual executeScript).
 */
function bootstrap(): void {
  if (window.__ambientNotesObserver) return;

  const emitToBackground = (event: YouTubeEvent): void => {
    const message: YouTubeEventMessage = {
      target: 'background',
      source: 'youtube',
      event,
    };
    try {
      void chrome.runtime.sendMessage(message).catch(() => {
        // Service worker asleep/restarting or extension reloaded. The next
        // event/tick will retry; never throw from a page event handler.
      });
    } catch {
      // "Extension context invalidated" after an extension reload.
    }
  };

  const observer = createObserver(emitToBackground);
  window.__ambientNotesObserver = observer;
  observer.start();

  chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return undefined;
    const command = message as { target?: unknown; type?: unknown };
    if (command.target !== 'youtube-content') return undefined;

    if (command.type === 'PING_CONTENT') {
      const response: ContentCommandResponse = { ok: true, contentVersion: CONTENT_SCRIPT_VERSION };
      sendResponse(response);
      return undefined;
    }

    if (command.type === 'GET_CONTENT_STATE') {
      sendResponse(observer.getStateSnapshot());
      return undefined;
    }

    if (command.type === 'SET_OBSERVING') {
      const observing = (message as { observing?: unknown }).observing === true;
      if (observing) observer.start();
      else observer.stop();
      const response: ContentCommandResponse = { ok: true, observing };
      sendResponse(response);
      return undefined;
    }

    if (command.type === 'PLAY_VIDEO') {
      const video = observer.getActiveVideoElement();
      if (video && video.paused) {
        void video.play().catch(() => {});
      }
      sendResponse({ ok: true });
      return undefined;
    }

    if (command.type === 'CAPTURE_FRAME_REQUEST') {
      const request = message as CaptureFrameRequestCommand;
      const video = observer.getActiveVideoElement();
      const outcome = captureVideoFrame(video);
      const response: FrameResultResponse = outcome.ok
        ? { ok: true, frame: outcome.frame }
        : { ok: false, error: `${outcome.error} (${request.reason})` };
      sendResponse(response);
      return undefined;
    }

    return undefined;
  });
}

bootstrap();
