import type { ThemePreference } from '../../lib/types';
import { readStorage, writeStorage } from './persistence';

/** Remembers the last applied theme so the next launch paints it before the library loads. */
const THEME_CACHE_KEY = 'promptbox.theme.v1';

function setThemeAttribute(theme: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') {
    root.dataset.theme = theme;
  } else {
    root.removeAttribute('data-theme');
  }
}

/** `light`/`dark` → `<html data-theme>`; `system` → no attribute (follow prefers-color-scheme). */
export function applyTheme(theme: ThemePreference): void {
  setThemeAttribute(theme);
  writeStorage(THEME_CACHE_KEY, theme);
}

/** Applies the theme remembered from the previous session (call before the first render). */
export function applyCachedTheme(): void {
  const cached = readStorage(THEME_CACHE_KEY);
  if (cached === 'light' || cached === 'dark' || cached === 'system') setThemeAttribute(cached);
}
