/**
 * Pure helpers for inspecting image data URLs without a DOM. The background
 * service worker uses these on frames captured through `chrome.tabs.captureVisibleTab`,
 * where no <canvas> (and therefore no decoded width/height) is available.
 */

const MAX_HEADER_BYTES = 64 * 1024;

function decodeBase64Prefix(dataUrl: string, maxBytes: number): Uint8Array | null {
  if (typeof dataUrl !== 'string' || typeof atob !== 'function') return null;
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  const header = dataUrl.slice(0, comma).toLowerCase();
  if (!header.startsWith('data:') || !header.includes(';base64')) return null;

  let payload = dataUrl.slice(comma + 1).replace(/\s+/g, '');
  const neededChars = Math.ceil((maxBytes * 4) / 3);
  if (payload.length > neededChars) payload = payload.slice(0, neededChars);
  const remainder = payload.length % 4;
  if (remainder === 1) payload = payload.slice(0, -1);
  else if (remainder > 0) payload += '='.repeat(4 - remainder);
  if (payload.length === 0) return null;

  try {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Reads the pixel dimensions from a base64 JPEG data URL by scanning its
 * marker segments for a Start-Of-Frame (SOF0..SOF15, excluding DHT/JPG/DAC).
 * Returns null for non-JPEG or malformed input; never throws.
 */
export function readJpegDataUrlDimensions(dataUrl: string): { width: number; height: number } | null {
  if (typeof dataUrl !== 'string') return null;
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  const header = dataUrl.slice(0, comma).toLowerCase();
  if (!header.startsWith('data:image/jpeg') && !header.startsWith('data:image/jpg')) return null;

  const bytes = decodeBase64Prefix(dataUrl, MAX_HEADER_BYTES);
  if (!bytes || bytes.length < 4) return null;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null; // SOI marker

  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = bytes[offset + 1] ?? 0;
    while (marker === 0xff && offset + 2 < bytes.length) {
      offset += 1;
      marker = bytes[offset + 1] ?? 0;
    }
    offset += 2;

    // Standalone markers without a length field.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    // End of image or start of scan: no frame header follows.
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 1 >= bytes.length) break;

    const length = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
    if (length < 2) break;

    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      // length(2) + precision(1) + height(2) + width(2)
      if (offset + 7 > bytes.length) return null;
      const height = ((bytes[offset + 3] ?? 0) << 8) | (bytes[offset + 4] ?? 0);
      const width = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
      if (width > 0 && height > 0) return { width, height };
      return null;
    }

    offset += length;
  }
  return null;
}
