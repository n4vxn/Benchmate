import { FRAME_JPEG_QUALITY, MAX_FRAME_HEIGHT, MAX_FRAME_WIDTH } from '../shared/constants';
import type { LiveFrame } from '../shared/types';

export { readJpegDataUrlDimensions } from './data-url';

export type FrameCaptureOutcome = { ok: true; frame: LiveFrame } | { ok: false; error: string };

/** Approximate decoded byte size of a base64 data URL. */
export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return dataUrl.length;
  const payload = dataUrl.length - comma - 1;
  const padding = dataUrl.endsWith('==') ? 2 : dataUrl.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((payload * 3) / 4) - padding);
}

/**
 * Grab one JPEG frame from the active <video> element into an offscreen canvas.
 * Failures (no frame yet, DRM/tainted canvas, memory limits) are returned as a
 * descriptive result rather than thrown, so the engine can continue without frames.
 */
export function captureVideoFrame(video: HTMLVideoElement | null): FrameCaptureOutcome {
  if (!video) return { ok: false, error: 'No active <video> element found on this tab.' };
  if (video.readyState < 2) return { ok: false, error: 'The video frame is not ready yet (readyState < 2).' };

  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (!sourceWidth || !sourceHeight) {
    return { ok: false, error: 'The <video> element has no decoded frame dimensions yet.' };
  }

  const scale = Math.min(1, MAX_FRAME_WIDTH / sourceWidth, MAX_FRAME_HEIGHT / sourceHeight);
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) return { ok: false, error: 'Could not create a 2D canvas context.' };

  try {
    context.drawImage(video, 0, 0, width, height);
    let dataUrl: string;
    try {
      dataUrl = canvas.toDataURL('image/jpeg', FRAME_JPEG_QUALITY);
    } catch (firstError) {
      // Fallback: try a standard quality; if the canvas is tainted both calls throw.
      try {
        dataUrl = canvas.toDataURL('image/jpeg');
      } catch {
        const message = firstError instanceof Error ? firstError.message : String(firstError);
        return { ok: false, error: `Frame capture blocked (tainted or protected video): ${message}` };
      }
    }
    if (!dataUrl.startsWith('data:image/')) {
      return { ok: false, error: 'Canvas did not produce a JPEG data URL.' };
    }
    const videoTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    return {
      ok: true,
      frame: {
        dataUrl,
        mimeType: 'image/jpeg',
        width,
        height,
        sizeBytes: estimateDataUrlBytes(dataUrl),
        videoTime,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Frame capture failed: ${message}` };
  } finally {
    // Release the backing store promptly; the data URL is already encoded.
    canvas.width = 0;
    canvas.height = 0;
  }
}
