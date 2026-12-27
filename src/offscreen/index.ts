import { isOffscreenCommand } from '../shared/messaging';
import type {
  OffscreenCommand,
  OffscreenCommandData,
  OffscreenCommandResponse,
  OffscreenEvent,
  OffscreenEventMessage,
} from '../shared/types';
import { AudioCaptureController } from './audio-recorder';

/**
 * Offscreen document entry point. Chrome allows getUserMedia for a tabCapture
 * stream id only from an extension document with the `USER_MEDIA` reason; the
 * service worker itself has no DOM/media APIs.
 */

function emitEvent(event: OffscreenEvent): Promise<unknown> | void {
  const message: OffscreenEventMessage = { target: 'background', source: 'offscreen', event };
  try {
    return chrome.runtime.sendMessage(message).catch(() => {
      // Background service worker asleep/restarting; metadata events are
      // advisory and IndexedDB already has the audio chunk.
    });
  } catch {
    // Extension context invalidated during reload.
    return undefined;
  }
}

const controller = new AudioCaptureController(emitEvent);

async function handleCommand(command: OffscreenCommand): Promise<OffscreenCommandData> {
  switch (command.command) {
    case 'PING':
      return controller.ping();
    case 'START_CAPTURE':
      return controller.startCapture({
        streamId: command.streamId,
        sessionId: command.sessionId,
        clock: command.clock,
        startRecording: command.startRecording,
        timesliceMs: command.timesliceMs,
      });
    case 'STOP_CAPTURE':
      return controller.stopCapture();
    case 'START_RECORDING':
      return controller.startRecording(command.sessionId, command.clock);
    case 'STOP_RECORDING':
      return controller.stopRecording();
    case 'PAUSE_RECORDING':
      return controller.pauseRecording();
    case 'RESUME_RECORDING':
      return controller.resumeRecording();
    case 'SYNC_CLOCK':
      return controller.syncClock(command.clock);
    default: {
      const exhaustive: never = command;
      throw new Error(`Unsupported offscreen command: ${JSON.stringify(exhaustive)}`);
    }
  }
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (!isOffscreenCommand(message)) return undefined;

  handleCommand(message)
    .then((data) => {
      const response: OffscreenCommandResponse = { ok: true, data };
      sendResponse(response);
    })
    .catch((error: unknown) => {
      const response: OffscreenCommandResponse = {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
      sendResponse(response);
    });
  return true; // keep the message channel open for the async response
});

// Best-effort cleanup if Chrome ever tears the offscreen document down while recording.
window.addEventListener('pagehide', () => {
  void controller.stopCapture().catch(() => undefined);
});

console.info('[Ambient Notes] Offscreen audio recorder ready');
