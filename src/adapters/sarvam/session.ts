/**
 * Defensive accessors for the Sarvam-specific session settings.
 *
 * These fields are optional on `SessionRecord`; reading them through this module
 * keeps the adapters resilient when an older persisted session (or a test
 * fixture) predates them.
 */

import type { SessionRecord } from '../../shared/types';

export type TranscriptMode = 'codemix' | 'translate' | 'translit';

export interface SarvamSessionFields {
  transcriptMode?: string | null;
  inputLanguageOverride?: string | null;
  noteLanguage?: string | null;
  detectedLanguage?: string | null;
}

export const DEFAULT_NOTE_LANGUAGE = 'en-IN';
export const DEFAULT_TRANSCRIPT_MODE: TranscriptMode = 'codemix';

function sessionFields(session: SessionRecord | null | undefined): SarvamSessionFields {
  if (!session || typeof session !== 'object') return {};
  return session as unknown as SarvamSessionFields;
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** `'codemix' | 'translate' | 'translit'`; anything else falls back to `codemix`. */
export function resolveTranscriptMode(session: SessionRecord | null | undefined): TranscriptMode {
  const mode = trimmedString(sessionFields(session).transcriptMode).toLowerCase();
  if (mode === 'translate' || mode === 'translit' || mode === 'codemix') return mode;
  return DEFAULT_TRANSCRIPT_MODE;
}

/** Explicit STT language code, or null when the language should be auto-detected. */
export function resolveSttLanguageCode(session: SessionRecord | null | undefined): string | null {
  const override = trimmedString(sessionFields(session).inputLanguageOverride);
  if (!override) return null;
  const lower = override.toLowerCase();
  if (lower === 'auto' || lower === 'unknown') return null;
  return override;
}

/** Note language (BCP-47), defaulting to `en-IN`. */
export function resolveNoteLanguage(session: SessionRecord | null | undefined): string {
  return trimmedString(sessionFields(session).noteLanguage) || DEFAULT_NOTE_LANGUAGE;
}

/** Language detected by STT for this session, when known. */
export function resolveDetectedLanguage(session: SessionRecord | null | undefined): string | null {
  return trimmedString(sessionFields(session).detectedLanguage) || null;
}
