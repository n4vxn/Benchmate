/**
 * Small pure helpers shared by the Session View panes, global chat and review.
 * No DOM access, no side effects — safe to import from anywhere in the workspace.
 */
import type { ChatCitation, SessionBundle } from '../../data/types';
import type { FrameTriggerReason } from '../../../shared/types';
import { isSafeHttpUrl, stripMarkdown } from '../../../shared/ui-utils';

/* ------------------------------- Slides ---------------------------------- */

const TRIGGER_LABELS: Record<FrameTriggerReason, string> = {
  manual: 'Manual',
  periodic: 'Periodic sample',
  scene_change: 'Scene change',
  moment_filter: 'Moment filter',
  flush: 'Flush',
};

/** Human label for the reason a frame was captured. */
export function triggerLabel(reason: FrameTriggerReason): string {
  return TRIGGER_LABELS[reason] || 'Captured';
}

/* ------------------------------ YouTube URLs ------------------------------ */

function isYouTubeHost(hostname: string): boolean {
  const host = hostname.replace(/^www\./i, '').toLowerCase();
  return (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com' ||
    host === 'youtu.be'
  );
}

/**
 * Deep-links a safe source URL to a timestamp. YouTube URLs get `t=<seconds>s`;
 * other safe URLs are returned unchanged. Returns null when the URL is unsafe.
 */
export function withYouTubeTime(rawUrl: string | null | undefined, seconds: number): string | null {
  if (!isSafeHttpUrl(rawUrl)) return null;
  try {
    const url = new URL(rawUrl);
    if (!isYouTubeHost(url.hostname)) return rawUrl;
    if (Number.isFinite(seconds) && seconds > 0) {
      url.searchParams.set('t', `${Math.floor(seconds)}s`);
    }
    return url.toString();
  } catch {
    return null;
  }
}

/** `session_<videoId>` -> `<videoId>` when it looks like a YouTube id. */
export function videoIdFromSessionId(sessionId: string): string | null {
  const prefix = 'session_';
  if (!sessionId.startsWith(prefix)) return null;
  const videoId = sessionId.slice(prefix.length);
  return /^[A-Za-z0-9_-]{6,24}$/.test(videoId) ? videoId : null;
}

/**
 * Fallback href for a chat citation: opens the original YouTube video at the
 * cited moment. Only deterministic `session_<videoId>` ids are turned into URLs.
 */
export function youtubeCitationHref(citation: ChatCitation): string | null {
  const videoId = videoIdFromSessionId(citation.sessionId);
  if (!videoId) return null;
  const params = new URLSearchParams({ v: videoId });
  if (citation.startTime != null && Number.isFinite(citation.startTime) && citation.startTime > 0) {
    params.set('t', `${Math.floor(citation.startTime)}s`);
  }
  return `https://www.youtube.com/watch?${params.toString()}`;
}

/* --------------------------- Chat suggestions ---------------------------- */

const STOP_WORDS =
  /^(?:the|a|an|and|or|but|of|to|in|on|for|with|is|are|was|were|be|by|as|at|from|that|this|it|its|your|you|we|our|their|how|why|what|when|whenever|which|who|into|about)$/i;

/** Pulls a short, natural-sounding topic phrase out of a longer piece of text. */
export function keywordFromText(text: string, maxWords = 6, maxChars = 46): string {
  const clean = stripMarkdown(text || '')
    .replace(/["“”'’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const firstClause = clean.split(/[.;:!?—–]| - /)[0]?.trim() || clean;
  const words = firstClause.split(' ').filter(Boolean).slice(0, maxWords);
  // Drop trailing filler words so the question reads naturally.
  while (words.length > 1 && STOP_WORDS.test(words[words.length - 1])) words.pop();
  let term = words.join(' ').replace(/[.,;:!?]+$/g, '');
  if (term.length > maxChars) {
    term = term.slice(0, maxChars);
    const lastSpace = term.lastIndexOf(' ');
    if (lastSpace > maxChars * 0.5) term = term.slice(0, lastSpace);
    term = term.replace(/[.,;:!?]+$/g, '');
  }
  return term.replace(/["“”]/g, '').trim();
}

const GENERIC_SECTION_TITLES =
  /^(overview|summary|key takeaways|takeaways|review questions|questions|timeline|conclusion|introduction|notes)$/i;

/** Topic term for the third suggested question in session chat. */
export function sessionKeywordTerm(bundle: SessionBundle): string {
  const chapterTitle = bundle.session.chapters[0]?.title ?? '';
  if (chapterTitle) {
    const term = keywordFromText(chapterTitle, 6, 44);
    if (term) return term;
  }
  const section = bundle.sections.find((item) => !GENERIC_SECTION_TITLES.test(item.title.trim()));
  if (section) {
    const term = keywordFromText(section.title, 6, 44);
    if (term) return term;
  }
  const playlistTitle = bundle.playlist?.title ?? '';
  if (playlistTitle) {
    const term = keywordFromText(playlistTitle, 5, 44);
    if (term) return term;
  }
  const takeaway = bundle.keyTakeaways[0] ?? '';
  if (takeaway) {
    const term = keywordFromText(takeaway, 7, 46);
    if (term) return term;
  }
  return keywordFromText(bundle.session.title, 6, 46);
}

/** Three suggested questions for the session-scoped chat. */
export function sessionChatSuggestions(bundle: SessionBundle): string[] {
  const suggestions = ['Summarize this session', 'What are the key takeaways?'];
  const term = sessionKeywordTerm(bundle);
  if (term) suggestions.push(`What does it say about ${term}?`);
  return suggestions;
}
