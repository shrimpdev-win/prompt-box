import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { LANGUAGE_PREFERENCES, type LanguagePreference } from './types';
import messages from './locales/messages.json';

export type Locale = Exclude<LanguagePreference, 'system'>;
type Translation = [string, string, string]; // English, Simplified Chinese, Japanese; Korean is the key.
const dictionary = messages as unknown as Record<string, Translation>;
const listeners = new Set<() => void>();
const CACHE_KEY = 'promptbox.language';
let preference: LanguagePreference = 'system';
let systemLocale: string | undefined;
let locale: Locale = resolveLocale('system');

export function resolveLocale(value: LanguagePreference, languages: readonly string[] = navigator.languages): Locale {
  if (value !== 'system') return value;
  const primary = (languages[0] ?? 'en').toLowerCase().split(/[-_]/)[0];
  return primary === 'ko' || primary === 'zh' || primary === 'ja' ? primary : 'en';
}

export function getLocale(): Locale { return locale; }
export function useLocale(): Locale {
  return useSyncExternalStore((notify) => { listeners.add(notify); return () => { listeners.delete(notify); }; }, getLocale, getLocale);
}

export function applyLanguage(value: LanguagePreference): void {
  preference = LANGUAGE_PREFERENCES.includes(value) ? value : 'system';
  const next = resolveLocale(preference, systemLocale ? [systemLocale] : navigator.languages);
  document.documentElement.lang = next === 'zh' ? 'zh-CN' : next;
  try { localStorage.setItem(CACHE_KEY, preference); } catch { /* Library remains the source of truth. */ }
  if (next !== locale) {
    locale = next;
    listeners.forEach(notify => notify());
  }
  const windowKind = document.documentElement.dataset.window;
  document.title = t(windowKind === 'dock' ? '프롬프트박스 도킹 패널' : windowKind === 'quick' ? '프롬프트박스 빠른 호출' : '프롬프트박스');
}

export async function initializeLanguage(): Promise<void> {
  try {
    if ('__TAURI_INTERNALS__' in window) {
      systemLocale = await invoke<string>('get_system_locale');
    }
  } catch { /* Browser language is the fallback if the OS locale is unavailable. */ }
  let cached: LanguagePreference = 'system';
  try {
    const saved = localStorage.getItem(CACHE_KEY);
    if (LANGUAGE_PREFERENCES.includes(saved as LanguagePreference)) cached = saved as LanguagePreference;
  } catch { /* Storage is optional. */ }
  applyLanguage(cached);
  window.addEventListener('languagechange', () => {
    void (async () => {
      if ('__TAURI_INTERNALS__' in window) {
        try { systemLocale = await invoke<string>('get_system_locale'); } catch { /* Keep previous OS locale. */ }
      }
      applyLanguage(preference);
    })();
  });
}

/** Translate application-owned copy only; never pass prompt contents or user names here. */
export function t(key: string, ...values: unknown[]): string {
  const entry = Object.prototype.hasOwnProperty.call(dictionary, key) ? dictionary[key] : undefined;
  const translated = locale === 'ko' || !entry ? key : entry[locale === 'en' ? 0 : locale === 'zh' ? 1 : 2];
  return translated.replace(/\{(\d+)\}/g, (token, index: string) => Number(index) < values.length ? String(values[Number(index)]) : token);
}

/** Backend errors use stable Korean messages; translate the message while preserving details. */
export function translateError(message: string): string {
  if (Object.prototype.hasOwnProperty.call(dictionary, message)) return t(message);
  for (const key of Object.keys(dictionary)) {
    // Error templates begin with fixed copy. Generic suffixes such as "{0}자"
    // must never consume diagnostic details or a user's variable name.
    if (key.indexOf('{0}') < 4) continue;
    const pattern = key.split(/\{\d+\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([\\s\\S]*?)');
    const match = new RegExp(`^${pattern}$`).exec(message);
    if (match) {
      const details = match.slice(1);
      // Other placeholders may contain user-authored names or raw accelerators.
      if (key === '저장하지 못했어요: {0}' || key === '데이터 폴더를 열지 못했어요: {0}'
        || key === '데이터 폴더를 찾을 수 없어요: {0}' || key === '단축키를 등록하지 못했어요. 다른 프로그램이 사용 중일 수 있어요: {0}') {
        return t(key, ...details.map(translateError));
      }
      return t(key, ...details);
    }
  }
  return message;
}

export function translateStoreMessage(message: string): string {
  return message.split('\n').filter(Boolean).map(translateError).join(' ');
}
