/**
 * Generic browser-safe helpers used by both the side panel and workspace.
 * (No React / no workspace-specific data dependencies.)
 */
import type { ExportPayload } from './types';

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSafeImageDataUrl(value: unknown): value is string {
  return typeof value === 'string' && /^data:image\/(?:png|jpe?g|webp|gif|avif|svg\+xml);/i.test(value);
}

export function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** Hostname without `www.` for source badges ("youtube.com"). */
export function hostnameLabel(rawUrl: string | null | undefined): string {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

/** Short source URL: youtube.com/watch?v=… or the cleaned hostname. */
export function compactSourceUrl(rawUrl: string | null | undefined): string {
  if (!rawUrl) return '';
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.replace(/^www\./i, '');
    if (host === 'youtube.com' && url.searchParams.get('v')) {
      return `${host}/watch?v=${url.searchParams.get('v')}`;
    }
    const path = url.pathname.length > 1 ? url.pathname.replace(/\/$/, '') : '';
    return `${host}${path}`;
  } catch {
    return rawUrl;
  }
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local 24h clock "14:05:33". */
export function formatClockTime(value: number | string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** Local clock with ms: "14:05:33.042". */
export function formatLogClock(value: number): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--:--:--.---';
  return `${formatClockTime(value)}.${String(date.getMilliseconds()).padStart(3, '0')}`;
}

/** "Dec 23, 2026, 09:01 PM". */
export function formatDateTime(value: number | string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return typeof value === 'string' && value ? value : '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** "Dec 23" / "Dec 23, 2025" if the year differs from now. */
export function formatShortDate(value: number | string, now: number = Date.now()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/** Coarse relative time: "just now", "12m ago", "3h ago", "Yesterday", "Dec 23". */
export function formatRelativeTime(value: number | string, now: number = Date.now()): string {
  const date = new Date(value).getTime();
  if (Number.isNaN(date)) return '—';
  const diffMs = now - date;
  const future = diffMs < 0;
  const absMinutes = Math.floor(Math.abs(diffMs) / 60_000);
  let label: string;
  if (absMinutes < 1) label = 'just now';
  else if (absMinutes < 60) label = `${absMinutes}m ago`;
  else if (absMinutes < 60 * 24) label = `${Math.floor(absMinutes / 60)}h ago`;
  else if (absMinutes < 60 * 24 * 2) label = 'Yesterday';
  else if (absMinutes < 60 * 24 * 7) label = `${Math.floor(absMinutes / (60 * 24))}d ago`;
  else return formatShortDate(value, now);
  return future && label !== 'just now' ? `in ${label.replace(/ ago$/, '')}` : label;
}

/** "01:23" → 83; invalid → null. */
export function parseTimestampLabel(label: string): number | null {
  const parts = label.trim().split(':').map(Number);
  if (parts.some((part) => !Number.isFinite(part) || part < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

/** HTML-escapes text for safe interpolation. */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Removes common Markdown markers for compact previews and plain-text search. */
export function stripMarkdown(markdown: string): string {
  return (markdown || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Joins truthy class names. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** Triggers a browser download from an export payload via a temporary object URL. */
export function triggerDownload(payload: ExportPayload): void {
  const filename = payload.filename.trim() || 'ambient-notes-export';
  const blob = new Blob([payload.content], { type: payload.mimeType || 'text/plain;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
  }
}

/** Opens the full workspace tab, optionally deep-linked to a session/tab. */
export function openWorkspace(options: { sessionId?: string; tab?: string; viewing?: 'library' } = {}): void {
  let hash = '#/library';
  if (options.sessionId) {
    const params = new URLSearchParams();
    if (options.tab) params.set('tab', options.tab);
    const query = params.toString();
    hash = `#/session/${encodeURIComponent(options.sessionId)}${query ? `?${query}` : ''}`;
  }
  const url = chrome.runtime.getURL(`workspace.html${hash}`);
  try {
    void chrome.tabs.create({ url }).catch(() => {
      window.open(url, '_blank', 'noopener');
    });
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}

/** Computes an estimated decoded size for a base64 data URL. */
export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return dataUrl.length;
  const payload = dataUrl.slice(comma + 1);
  if (!/;base64/i.test(dataUrl.slice(0, comma))) return payload.length;
  const clean = payload.replace(/\s+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}
