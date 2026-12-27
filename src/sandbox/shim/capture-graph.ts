/**
 * Live "tab capture" for the sandbox.
 *
 * Chrome's chrome.tabCapture hands an extension a stream of the tab's audio.
 * A web page cannot do that, but the dummy TubeLab page owns the <video>
 * element, so we can route its audio through the Web Audio API:
 *
 *   <video> → MediaElementAudioSourceNode ─┬→ AudioContext.destination (stays audible)
 *                                          └→ MediaStreamAudioDestinationNode → MediaStream
 *
 * That MediaStream is what the real offscreen AudioCaptureController receives
 * from navigator.mediaDevices.getUserMedia({ audio: { mandatory: {
 * chromeMediaSource: 'tab' } } }) and records with MediaRecorder. Every sample
 * is captured live from whatever the judge is playing.
 */
import { sandboxBridge } from './bridge';

let audioContext: AudioContext | null = null;
let sourceNode: MediaElementAudioSourceNode | null = null;
let sourceVideo: HTMLVideoElement | null = null;
let destination: MediaStreamAudioDestinationNode | null = null;
/** True while the extension holds a capture stream (getUserMedia was called). */
let captureRequested = false;

function ensureContext(): AudioContext {
  if (!audioContext) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error('Web Audio is not available in this browser.');
    audioContext = new Ctor({ latencyHint: 'playback' });
  }
  return audioContext;
}

function disconnectSource(): void {
  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch {
      // Already disconnected.
    }
  }
  sourceNode = null;
  sourceVideo = null;
}

function destinationIsLive(node: MediaStreamAudioDestinationNode | null): boolean {
  if (!node) return false;
  const tracks = node.stream.getAudioTracks();
  return tracks.length > 0 && tracks.some((track) => track.readyState === 'live');
}

function attachSourceIfCapturing(): void {
  if (!captureRequested || !destination || !destinationIsLive(destination)) return;
  const video = sandboxBridge.tab.video;
  if (!video) return;
  const ctx = ensureContext();

  if (sourceNode && sourceVideo === video) {
    // Reuse the existing MediaElementAudioSourceNode (a media element can only
    // ever have one) and route it to the fresh capture destination.
    try {
      sourceNode.connect(destination);
    } catch {
      // Already connected.
    }
    return;
  }

  disconnectSource();
  try {
    sourceNode = ctx.createMediaElementSource(video);
    sourceVideo = video;
    sourceNode.connect(ctx.destination); // keep the clip audible to the judge
    sourceNode.connect(destination);
  } catch (error) {
    console.warn('[sandbox] Could not route the video into the capture graph', error);
    sourceNode = null;
    sourceVideo = null;
  }
}

/** Called by the offscreen recorder via the getUserMedia patch. */
export function getTabCaptureStream(): MediaStream {
  const ctx = ensureContext();
  if (!destinationIsLive(destination)) {
    destination = ctx.createMediaStreamDestination();
  }
  captureRequested = true;
  attachSourceIfCapturing();
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  return destination!.stream;
}

/** Resume the AudioContext after a user gesture (video play, Start Listening). */
export function resumeCaptureContext(): void {
  if (audioContext && audioContext.state === 'suspended') {
    void audioContext.resume().catch(() => undefined);
  }
}

/**
 * Host → shim: the dummy page mounted a new watch <video> (or unmounted it).
 *
 * Switching videos inside the sandbox is an SPA navigation, so the captured
 * MediaStream must stay alive — exactly like Chrome's tabCapture stream when
 * YouTube swaps videos. Only the audio source node changes: the old element is
 * disconnected and the new one is routed into the existing destination stream
 * so the real offscreen recorder keeps recording without a gap.
 */
export function setActiveVideo(video: HTMLVideoElement | null): void {
  if (video === sandboxBridge.tab.video) return;
  sandboxBridge.tab.video = video;

  if (video && captureRequested && destination && destinationIsLive(destination)) {
    attachSourceIfCapturing();
    return;
  }
  disconnectSource();
}
