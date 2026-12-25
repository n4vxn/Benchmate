import { afterEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_LOCAL_SETTINGS_KEY } from '../src/shared/constants';
import {
  DEFAULT_SETTINGS,
  LANGUAGE_OPTIONS,
  NOTE_LANGUAGE_OPTIONS,
  PAUSE_THRESHOLD_OPTIONS,
  TRANSCRIPT_MODE_OPTIONS,
  clearSettings,
  getPauseThresholdMs,
  hasApiKey,
  languageLabel,
  loadSettings,
  normalizeSettings,
  saveSettings,
  subscribeSettings,
  type AppSettings,
} from '../src/shared/settings';

const g = globalThis as unknown as { chrome?: unknown; localStorage?: unknown };

function deleteGlobalChrome(): void {
  Reflect.deleteProperty(globalThis, 'chrome');
}

function deleteGlobalLocalStorage(): void {
  Reflect.deleteProperty(globalThis, 'localStorage');
}

function installChromeLocal(): {
  store: Map<string, unknown>;
  get: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
} {
  const store = new Map<string, unknown>();
  const get = vi.fn(async (key: string | string[]) => {
    if (typeof key === 'string') return { [key]: store.get(key) };
    const result: Record<string, unknown> = {};
    for (const name of key) if (store.has(name)) result[name] = store.get(name);
    return result;
  });
  const set = vi.fn(async (values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values)) store.set(key, value);
  });
  const remove = vi.fn(async (key: string | string[]) => {
    for (const name of Array.isArray(key) ? key : [key]) store.delete(name);
  });
  g.chrome = { storage: { local: { get, set, remove } } };
  return { store, get, set, remove };
}

function installLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  g.localStorage = {
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
  return store;
}

afterEach(() => {
  deleteGlobalChrome();
  deleteGlobalLocalStorage();
});

describe('settings normalization', () => {
  it('falls back to defaults for missing, null or non-object input', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings('not-an-object')).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings(42)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({})).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toEqual({
      apiKey: '',
      defaultNoteLanguage: 'en-IN',
      defaultTranscriptMode: 'codemix',
      defaultInputLanguage: 'auto',
      pauseThreshold: 30,
      liveAppend: true,
    });
  });

  it('trims the API key and keeps valid values', () => {
    const settings = normalizeSettings({
      apiKey: '  sk_test_abc  ',
      defaultNoteLanguage: 'hi-IN',
      defaultTranscriptMode: 'translate',
      defaultInputLanguage: 'ta-IN',
      pauseThreshold: 60,
      liveAppend: false,
    });
    expect(settings).toEqual({
      apiKey: 'sk_test_abc',
      defaultNoteLanguage: 'hi-IN',
      defaultTranscriptMode: 'translate',
      defaultInputLanguage: 'ta-IN',
      pauseThreshold: 60,
      liveAppend: false,
    });
  });

  it('validates pauseThreshold, transcript mode, note language, input language and booleans', () => {
    expect(normalizeSettings({ pauseThreshold: 'manual' }).pauseThreshold).toBe('manual');
    expect(normalizeSettings({ pauseThreshold: 60 }).pauseThreshold).toBe(60);
    expect(normalizeSettings({ pauseThreshold: 30 }).pauseThreshold).toBe(30);
    // Numeric strings from select controls coerce to the numeric thresholds.
    expect(normalizeSettings({ pauseThreshold: '60' }).pauseThreshold).toBe(60);
    expect(normalizeSettings({ pauseThreshold: '30' }).pauseThreshold).toBe(30);
    // Invalid thresholds fall back to 30s.
    for (const invalid of [0, 45, -30, '45', 'never', null, undefined, Number.NaN]) {
      expect(normalizeSettings({ pauseThreshold: invalid }).pauseThreshold).toBe(30);
    }

    expect(normalizeSettings({ defaultTranscriptMode: 'codemix' }).defaultTranscriptMode).toBe('codemix');
    expect(normalizeSettings({ defaultTranscriptMode: 'translit' }).defaultTranscriptMode).toBe('translit');
    expect(normalizeSettings({ defaultTranscriptMode: 'bogus' }).defaultTranscriptMode).toBe('codemix');

    expect(normalizeSettings({ defaultNoteLanguage: 'ta-IN' }).defaultNoteLanguage).toBe('ta-IN');
    expect(normalizeSettings({ defaultNoteLanguage: 'doi-IN' }).defaultNoteLanguage).toBe('doi-IN');
    expect(normalizeSettings({ defaultNoteLanguage: 'xx-XX' }).defaultNoteLanguage).toBe('en-IN');
    expect(normalizeSettings({ defaultNoteLanguage: 123 }).defaultNoteLanguage).toBe('en-IN');
    expect(normalizeSettings({ defaultNoteLanguage: '   ' }).defaultNoteLanguage).toBe('en-IN');

    expect(normalizeSettings({ defaultInputLanguage: 'auto' }).defaultInputLanguage).toBe('auto');
    expect(normalizeSettings({ defaultInputLanguage: '  bn-IN ' }).defaultInputLanguage).toBe('bn-IN');
    expect(normalizeSettings({ defaultInputLanguage: '   ' }).defaultInputLanguage).toBe('auto');
    expect(normalizeSettings({ defaultInputLanguage: 7 }).defaultInputLanguage).toBe('auto');

    expect(normalizeSettings({ liveAppend: false }).liveAppend).toBe(false);
    expect(normalizeSettings({ liveAppend: true }).liveAppend).toBe(true);
    expect(normalizeSettings({ liveAppend: 'no' }).liveAppend).toBe(true);
    expect(normalizeSettings({ liveAppend: 0 }).liveAppend).toBe(true);

    expect(normalizeSettings({ apiKey: 12345 }).apiKey).toBe('');
    expect(normalizeSettings({ apiKey: '   ' }).apiKey).toBe('');
  });

  it('exposes language, transcript mode and pause threshold options', () => {
    expect(LANGUAGE_OPTIONS).toHaveLength(23);
    expect(LANGUAGE_OPTIONS.map((option) => option.code)).toEqual([
      'en-IN',
      'hi-IN',
      'bn-IN',
      'ta-IN',
      'te-IN',
      'mr-IN',
      'gu-IN',
      'kn-IN',
      'ml-IN',
      'pa-IN',
      'or-IN',
      'as-IN',
      'ur-IN',
      'ne-IN',
      'sa-IN',
      'kok-IN',
      'ks-IN',
      'sd-IN',
      'mai-IN',
      'mni-IN',
      'brx-IN',
      'sat-IN',
      'doi-IN',
    ]);
    expect(NOTE_LANGUAGE_OPTIONS).toBe(LANGUAGE_OPTIONS);
    expect(TRANSCRIPT_MODE_OPTIONS.map((option) => option.value)).toEqual(['codemix', 'translate', 'translit']);
    for (const option of TRANSCRIPT_MODE_OPTIONS) {
      expect(option.label.length).toBeGreaterThan(0);
      expect(option.description.length).toBeGreaterThan(0);
    }
    expect(PAUSE_THRESHOLD_OPTIONS.map((option) => option.value)).toEqual([30, 60, 'manual']);
    expect(PAUSE_THRESHOLD_OPTIONS.map((option) => option.label)).toEqual(['30 seconds', '60 seconds', 'Manual']);
  });

  it('languageLabel resolves known codes and falls back to the raw code', () => {
    expect(languageLabel('en-IN')).toBe('English');
    expect(languageLabel('hi-IN')).toBe('Hindi');
    expect(languageLabel('ta-IN')).toBe('Tamil');
    expect(languageLabel('doi-IN')).toBe('Dogri');
    expect(languageLabel('xx-XX')).toBe('xx-XX');
    expect(languageLabel('')).toBe('');
  });

  it('getPauseThresholdMs maps thresholds and returns null for manual', () => {
    expect(getPauseThresholdMs(30)).toBe(30_000);
    expect(getPauseThresholdMs(60)).toBe(60_000);
    expect(getPauseThresholdMs('manual')).toBeNull();
  });
});

describe('settings storage', () => {
  it('loads defaults when no storage exists at all', async () => {
    deleteGlobalChrome();
    deleteGlobalLocalStorage();
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);
    expect(await hasApiKey()).toBe(false);
  });

  it('loads, saves, subscribes and clears through chrome.storage.local', async () => {
    deleteGlobalLocalStorage();
    const chromeLocal = installChromeLocal();
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);

    const seen: AppSettings[] = [];
    const unsubscribe = subscribeSettings((settings) => seen.push(settings));

    const saved = await saveSettings({ apiKey: '  sk_secret_key  ', pauseThreshold: 60, liveAppend: false });
    expect(saved).toEqual({
      ...DEFAULT_SETTINGS,
      apiKey: 'sk_secret_key',
      pauseThreshold: 60,
      liveAppend: false,
    });
    expect(chromeLocal.set).toHaveBeenCalledWith({ [STORAGE_LOCAL_SETTINGS_KEY]: saved });
    expect(chromeLocal.store.get(STORAGE_LOCAL_SETTINGS_KEY)).toEqual(saved);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(saved);
    expect(await hasApiKey()).toBe(true);
    expect(await loadSettings()).toEqual(saved);

    // Partial patches merge over the stored settings.
    const patched = await saveSettings({ defaultNoteLanguage: 'hi-IN', defaultTranscriptMode: 'translit' });
    expect(patched.apiKey).toBe('sk_secret_key');
    expect(patched.pauseThreshold).toBe(60);
    expect(patched.liveAppend).toBe(false);
    expect(patched.defaultNoteLanguage).toBe('hi-IN');
    expect(patched.defaultTranscriptMode).toBe('translit');
    expect(seen).toHaveLength(2);

    // Invalid patch values normalize back to safe defaults.
    const normalized = await saveSettings({ pauseThreshold: 45 as unknown as 30, apiKey: '  padded  ' });
    expect(normalized.pauseThreshold).toBe(30);
    expect(normalized.apiKey).toBe('padded');
    expect(seen[2]?.pauseThreshold).toBe(30);

    unsubscribe();
    await saveSettings({ liveAppend: true });
    expect(seen).toHaveLength(3); // unsubscribed listener was not called again

    await clearSettings();
    expect(chromeLocal.remove).toHaveBeenCalledWith(STORAGE_LOCAL_SETTINGS_KEY);
    expect(chromeLocal.store.has(STORAGE_LOCAL_SETTINGS_KEY)).toBe(false);
    expect(await hasApiKey()).toBe(false);
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('falls back to localStorage when chrome.storage is unavailable', async () => {
    deleteGlobalChrome();
    const local = installLocalStorage();

    const saved = await saveSettings({ apiKey: 'sk_local', defaultNoteLanguage: 'ta-IN', pauseThreshold: 'manual' });
    expect(saved.apiKey).toBe('sk_local');
    expect(saved.pauseThreshold).toBe('manual');
    expect(local.has(STORAGE_LOCAL_SETTINGS_KEY)).toBe(true);
    expect(JSON.parse(local.get(STORAGE_LOCAL_SETTINGS_KEY) as string)).toEqual(saved);

    expect(await loadSettings()).toEqual(saved);
    expect(await hasApiKey()).toBe(true);

    await clearSettings();
    expect(local.has(STORAGE_LOCAL_SETTINGS_KEY)).toBe(false);
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('uses localStorage when chrome.storage.local fails and tolerates corrupt fallback data', async () => {
    const local = installLocalStorage();
    local.set(STORAGE_LOCAL_SETTINGS_KEY, JSON.stringify({ pauseThreshold: 60, defaultTranscriptMode: 'translate' }));
    g.chrome = {
      storage: {
        local: {
          get: vi.fn(async () => {
            throw new Error('storage unavailable');
          }),
          set: vi.fn(async () => {
            throw new Error('storage unavailable');
          }),
          remove: vi.fn(async () => {
            throw new Error('storage unavailable');
          }),
        },
      },
    };
    const loaded = await loadSettings();
    expect(loaded.pauseThreshold).toBe(60);
    expect(loaded.defaultTranscriptMode).toBe('translate');
    expect(loaded.apiKey).toBe('');

    // Corrupt JSON falls back to defaults.
    local.set(STORAGE_LOCAL_SETTINGS_KEY, '{not json');
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);

    // A throwing save still resolves and updates the in-memory/cache path.
    local.set(STORAGE_LOCAL_SETTINGS_KEY, '{}');
    const saved = await saveSettings({ pauseThreshold: 'manual' });
    expect(saved.pauseThreshold).toBe('manual');
  });

  it('isolates subscriber failures and unsubscribe is idempotent', async () => {
    installChromeLocal();
    const good = vi.fn();
    const unsubscribeBad = subscribeSettings(() => {
      throw new Error('listener boom');
    });
    const unsubscribeGood = subscribeSettings(good);
    await saveSettings({ liveAppend: false });
    expect(good).toHaveBeenCalledTimes(1);
    unsubscribeBad();
    unsubscribeBad();
    unsubscribeGood();
    unsubscribeGood();
    await saveSettings({ liveAppend: true });
    expect(good).toHaveBeenCalledTimes(1);
  });
});
