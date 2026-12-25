/**
 * User-facing settings for Sarvam-backed transcription, translation and drafting.
 *
 * Persisted in `chrome.storage.local` under STORAGE_LOCAL_SETTINGS_KEY, with a
 * best-effort `localStorage` fallback so workspace/side-panel previews outside
 * the extension runtime still work. The API key never appears in logs.
 */

import { STORAGE_LOCAL_SETTINGS_KEY } from './constants';
import type { InputLanguageOverride, TranscriptMode } from './types';

export type PauseThresholdSetting = 30 | 60 | 'manual';

export interface AppSettings {
  /** Sarvam AI subscription key. Empty string means "use deterministic mock adapters". */
  apiKey: string;
  /** Target language for newly generated notes. */
  defaultNoteLanguage: string;
  /** How speech is transcribed for new sessions. */
  defaultTranscriptMode: TranscriptMode;
  /** 'auto' or a forced input language for new sessions. */
  defaultInputLanguage: InputLanguageOverride;
  /** How long a pause must last before an automatic draft is generated, or 'manual'. */
  pauseThreshold: PauseThresholdSetting;
  /** When true, each stored audio chunk is transcribed while the video plays. */
  liveAppend: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  apiKey: '',
  defaultNoteLanguage: 'en-IN',
  defaultTranscriptMode: 'codemix',
  defaultInputLanguage: 'auto',
  pauseThreshold: 30,
  liveAppend: true,
};

export const LANGUAGE_OPTIONS: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'en-IN', label: 'English' },
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'bn-IN', label: 'Bengali' },
  { code: 'ta-IN', label: 'Tamil' },
  { code: 'te-IN', label: 'Telugu' },
  { code: 'mr-IN', label: 'Marathi' },
  { code: 'gu-IN', label: 'Gujarati' },
  { code: 'kn-IN', label: 'Kannada' },
  { code: 'ml-IN', label: 'Malayalam' },
  { code: 'pa-IN', label: 'Punjabi' },
  { code: 'or-IN', label: 'Odia' },
  { code: 'as-IN', label: 'Assamese' },
  { code: 'ur-IN', label: 'Urdu' },
  { code: 'ne-IN', label: 'Nepali' },
  { code: 'sa-IN', label: 'Sanskrit' },
  { code: 'kok-IN', label: 'Konkani' },
  { code: 'ks-IN', label: 'Kashmiri' },
  { code: 'sd-IN', label: 'Sindhi' },
  { code: 'mai-IN', label: 'Maithili' },
  { code: 'mni-IN', label: 'Manipuri' },
  { code: 'brx-IN', label: 'Bodo' },
  { code: 'sat-IN', label: 'Santali' },
  { code: 'doi-IN', label: 'Dogri' },
];

/** Note-language picker options (same codes as transcription; label via languageLabel). */
export const NOTE_LANGUAGE_OPTIONS = LANGUAGE_OPTIONS;

export const TRANSCRIPT_MODE_OPTIONS: ReadonlyArray<{
  value: TranscriptMode;
  label: string;
  description: string;
}> = [
  {
    value: 'codemix',
    label: 'Code-mix',
    description: 'Keep natural code-mixed speech (e.g. Hindi + English) as it is spoken.',
  },
  {
    value: 'translate',
    label: 'English',
    description: 'Transcribe speech directly into English.',
  },
  {
    value: 'translit',
    label: 'Roman',
    description: 'Write Indic speech in Roman script (transliteration).',
  },
];

export const PAUSE_THRESHOLD_OPTIONS: ReadonlyArray<{ value: PauseThresholdSetting; label: string }> = [
  { value: 30, label: '30 seconds' },
  { value: 60, label: '60 seconds' },
  { value: 'manual', label: 'Manual' },
];

const LANGUAGE_LABELS = new Map<string, string>(LANGUAGE_OPTIONS.map((option) => [option.code, option.label]));

export function languageLabel(code: string): string {
  if (typeof code !== 'string') return '';
  const trimmed = code.trim();
  if (!trimmed) return '';
  return LANGUAGE_LABELS.get(trimmed) ?? trimmed;
}

const TRANSCRIPT_MODES: ReadonlySet<string> = new Set(['codemix', 'translate', 'translit']);

function normalizeNoteLanguage(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_SETTINGS.defaultNoteLanguage;
  const trimmed = value.trim();
  return LANGUAGE_LABELS.has(trimmed) ? trimmed : DEFAULT_SETTINGS.defaultNoteLanguage;
}

function normalizeTranscriptMode(value: unknown): TranscriptMode {
  return typeof value === 'string' && TRANSCRIPT_MODES.has(value)
    ? (value as TranscriptMode)
    : DEFAULT_SETTINGS.defaultTranscriptMode;
}

function normalizeInputLanguage(value: unknown): InputLanguageOverride {
  if (typeof value !== 'string') return DEFAULT_SETTINGS.defaultInputLanguage;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_SETTINGS.defaultInputLanguage;
}

function normalizePauseThreshold(value: unknown): PauseThresholdSetting {
  if (value === 30 || value === 60 || value === 'manual') return value;
  if (value === '30') return 30;
  if (value === '60') return 60;
  return DEFAULT_SETTINGS.pauseThreshold;
}

/** Validates arbitrary stored/partial input into a complete, safe AppSettings object. */
export function normalizeSettings(raw: unknown): AppSettings {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    apiKey: typeof source.apiKey === 'string' ? source.apiKey.trim() : DEFAULT_SETTINGS.apiKey,
    defaultNoteLanguage: normalizeNoteLanguage(source.defaultNoteLanguage),
    defaultTranscriptMode: normalizeTranscriptMode(source.defaultTranscriptMode),
    defaultInputLanguage: normalizeInputLanguage(source.defaultInputLanguage),
    pauseThreshold: normalizePauseThreshold(source.pauseThreshold),
    liveAppend: typeof source.liveAppend === 'boolean' ? source.liveAppend : DEFAULT_SETTINGS.liveAppend,
  };
}

/** Milliseconds before an automatic draft fires; null means manual-only (no timer). */
export function getPauseThresholdMs(setting: PauseThresholdSetting): number | null {
  if (setting === 'manual') return null;
  if (setting === 60) return 60_000;
  return 30_000;
}

/* -------------------------------------------------------------------------- */
/* Storage + listeners                                                        */
/* -------------------------------------------------------------------------- */

type SettingsListener = (settings: AppSettings) => void;

const listeners = new Set<SettingsListener>();

function chromeLocalArea(): chrome.storage.LocalStorageArea | null {
  try {
    const candidate = (globalThis as { chrome?: typeof chrome }).chrome;
    const local = candidate?.storage?.local;
    if (local && typeof local.get === 'function' && typeof local.set === 'function') return local;
    return null;
  } catch {
    return null;
  }
}

function browserLocalStorage(): Storage | null {
  try {
    const candidate = (globalThis as { localStorage?: Storage }).localStorage;
    if (candidate && typeof candidate.getItem === 'function') return candidate;
    return null;
  } catch {
    return null;
  }
}

function readRawFromChrome(area: chrome.storage.LocalStorageArea): Promise<unknown> {
  return Promise.resolve(area.get(STORAGE_LOCAL_SETTINGS_KEY)).then((stored) => {
    if (!stored || typeof stored !== 'object') return undefined;
    return (stored as Record<string, unknown>)[STORAGE_LOCAL_SETTINGS_KEY];
  });
}

async function readStoredSettings(): Promise<unknown> {
  const area = chromeLocalArea();
  if (area) {
    try {
      return await readRawFromChrome(area);
    } catch {
      // Fall through to localStorage, then defaults.
    }
  }
  const local = browserLocalStorage();
  if (local) {
    try {
      const raw = local.getItem(STORAGE_LOCAL_SETTINGS_KEY);
      if (typeof raw === 'string' && raw.length > 0) return JSON.parse(raw) as unknown;
    } catch {
      // Corrupt or unavailable localStorage: use defaults.
    }
  }
  return undefined;
}

async function writeStoredSettings(settings: AppSettings): Promise<void> {
  const area = chromeLocalArea();
  if (area) {
    try {
      await area.set({ [STORAGE_LOCAL_SETTINGS_KEY]: settings });
      return;
    } catch {
      // Fall through to localStorage.
    }
  }
  const local = browserLocalStorage();
  if (local) {
    try {
      local.setItem(STORAGE_LOCAL_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Storage full/unavailable: settings stay in memory for this session.
    }
  }
}

async function removeStoredSettings(): Promise<void> {
  const area = chromeLocalArea();
  if (area) {
    try {
      if (typeof area.remove === 'function') await area.remove(STORAGE_LOCAL_SETTINGS_KEY);
      return;
    } catch {
      // Fall through.
    }
  }
  const local = browserLocalStorage();
  if (local) {
    try {
      local.removeItem(STORAGE_LOCAL_SETTINGS_KEY);
    } catch {
      // ignore
    }
  }
}

function publish(settings: AppSettings): void {
  for (const listener of [...listeners]) {
    try {
      listener(settings);
    } catch {
      // A faulty listener must not block other subscribers or settings writes.
    }
  }
}

/** Loads and normalizes persisted settings (defaults when nothing is stored). */
export async function loadSettings(): Promise<AppSettings> {
  const raw = await readStoredSettings();
  return { ...normalizeSettings(raw) };
}

/** Merges a partial patch over the persisted settings, saves, and notifies subscribers. */
export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  // Read fresh so writes from another context (or a cleared store) are never
  // overwritten by a stale in-memory copy.
  const current = await loadSettings();
  const next = normalizeSettings({ ...current, ...(patch ?? {}) });
  await writeStoredSettings(next);
  publish({ ...next });
  return { ...next };
}

/** Removes persisted settings and resets subscribers to defaults. */
export async function clearSettings(): Promise<void> {
  await removeStoredSettings();
  publish({ ...DEFAULT_SETTINGS });
}

/** Subscribes to saveSettings/clearSettings updates. Returns an unsubscribe function. */
export function subscribeSettings(callback: (settings: AppSettings) => void): () => void {
  if (typeof callback !== 'function') return () => undefined;
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

/** True when a non-empty Sarvam API key is stored. Never exposes the key itself. */
export async function hasApiKey(): Promise<boolean> {
  const settings = await loadSettings();
  return settings.apiKey.length > 0;
}
