/** Theme preference shared by the side panel and workspace page. */

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'ambient-notes.theme.v1';

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function getThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(stored) ? stored : 'dark';
  } catch {
    return 'system';
  }
}

export function resolveTheme(preference: ThemePreference, systemPrefersDark?: boolean): ResolvedTheme {
  if (preference === 'light' || preference === 'dark') return preference;
  const prefersDark =
    systemPrefersDark ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false);
  return prefersDark ? 'dark' : 'light';
}

function applyResolvedTheme(_theme: ResolvedTheme): void {
  // White-screen only: always keep the light theme tokens active.
  const root = document.documentElement;
  root.dataset.theme = 'light';
  root.classList.remove('dark');
  root.style.colorScheme = 'light';
}

/** Applies the stored preference and keeps `system` mode in sync with the OS. */
export function initTheme(): ThemePreference {
  // Sarvam-inspired white-screen direction: the app always renders in light mode.
  applyResolvedTheme('light');
  return 'light';
}

export function setThemePreference(preference: ThemePreference): ResolvedTheme {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // private mode / storage disabled: still apply for this page view
  }
  const resolved = resolveTheme(preference);
  applyResolvedTheme(resolved);
  return resolved;
}

/** Cycles system → light → dark → system for compact theme buttons. */
export function nextThemePreference(preference: ThemePreference): ThemePreference {
  if (preference === 'system') return 'light';
  if (preference === 'light') return 'dark';
  return 'system';
}
