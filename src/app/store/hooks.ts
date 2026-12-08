import { useRef, useSyncExternalStore } from 'react';
import type { AppState } from './contract';
import { getState, subscribe } from './core';
import { getLocale, useLocale, type Locale } from '../../lib/i18n';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Object.is, or element-wise / key-wise Object.is for arrays and plain objects. */
export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

interface SelectionCache<T> {
  locale: Locale;
  state: AppState;
  selector: (state: AppState) => T;
  value: T;
}

/**
 * Subscribes to a slice of the store. While `isEqual(previous, next)` holds
 * the previous selection object is returned, so selectors may build new
 * arrays/objects (and be inline functions) without re-render loops.
 */
export function useAppState<T>(
  selector: (state: AppState) => T,
  isEqual: (a: T, b: T) => boolean = shallowEqual,
): T {
  useLocale();
  const cache = useRef<SelectionCache<T> | null>(null);

  const getSnapshot = (): T => {
    const state = getState();
    const locale = getLocale();
    const cached = cache.current;
    if (cached !== null && cached.state === state && cached.selector === selector && cached.locale === locale) return cached.value;
    const value = selector(state);
    if (cached !== null && isEqual(cached.value, value)) {
      cache.current = { state, selector, value: cached.value, locale };
      return cached.value;
    }
    cache.current = { state, selector, value, locale };
    return value;
  };

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
