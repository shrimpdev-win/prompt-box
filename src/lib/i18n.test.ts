import { afterEach, describe, expect, it } from 'vitest';
import { applyLanguage, getLocale, resolveLocale, t, translateError } from './i18n';
import { MockBackend } from './mockBackend';
import { DEFAULT_SETTINGS, LANGUAGE_PREFERENCES, type Settings } from './types';

afterEach(() => applyLanguage('ko'));

describe('language preferences', () => {
  it('resolves system regions and unsupported languages deterministically', () => {
    for (const [system, result] of [['ko-KR', 'ko'], ['en-GB', 'en'], ['zh-TW', 'zh'], ['ja-JP', 'ja'], ['fr-FR', 'en']]) {
      expect(resolveLocale('system', [system])).toBe(result);
    }
    expect(resolveLocale('ja', ['ko-KR'])).toBe('ja');
    expect(resolveLocale('system', [])).toBe('en');
  });

  it('switches copy and document language without changing interpolation values', () => {
    for (const [language, title, htmlLang] of [['en', 'Settings', 'en'], ['ko', '설정', 'ko'], ['zh', '设置', 'zh-CN'], ['ja', '設定', 'ja']] as const) {
      applyLanguage(language);
      expect(getLocale()).toBe(language);
      expect(t('설정')).toBe(title);
      expect(document.documentElement.lang).toBe(htmlLang);
      expect(t('{0} 메뉴', '사용자 {{raw}}')).toContain('사용자 {{raw}}');
      expect(localStorage.getItem('promptbox.language')).toBe(language);
    }
  });

  it('translates backend errors and keeps unknown diagnostic details', () => {
    applyLanguage('en');
    expect(translateError('변수 이름이 중복됐어요: 사용자')).toBe('Duplicate variable name: 사용자');
    expect(translateError('OS error: EBUSY')).toBe('OS error: EBUSY');
    expect(translateError('저장하지 못했어요: 변수 이름이 중복됐어요: 설정')).toBe('Could not save: Duplicate variable name: 설정');
    expect(translateError('저장하지 못했어요: EBUSY')).toBe('Could not save: EBUSY');
  });

  it('persists every choice without changing prompts', async () => {
    localStorage.clear();
    const backend = new MockBackend();
    const before = await backend.loadLibrary();
    for (const language of LANGUAGE_PREFERENCES) {
      await backend.updateSettings({ ...DEFAULT_SETTINGS, language });
      const loaded = await backend.loadLibrary();
      expect(loaded.settings.language).toBe(language);
      expect(loaded.prompts).toEqual(before.prompts);
    }
    for (const language of ['fr', null, false, ['en']]) {
      await backend.updateSettings({ ...DEFAULT_SETTINGS, language } as unknown as Settings);
      expect((await backend.loadLibrary()).settings.language).toBe('system');
    }
  });
});
