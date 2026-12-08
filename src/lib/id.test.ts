import { afterEach, describe, expect, it, vi } from 'vitest';
import { newId } from './id';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('newId', () => {
  it('uses crypto.randomUUID when there is one', () => {
    expect(newId({ randomUUID: () => '00000000-0000-4000-8000-000000000000' })).toBe(
      '00000000-0000-4000-8000-000000000000',
    );
    expect(newId()).toMatch(UUID_V4);
  });

  it('builds a UUID v4 from crypto.getRandomValues when randomUUID is missing (non-secure context)', () => {
    const getRandomValues = vi.fn((array: Uint8Array) => {
      array.fill(0xab);
      return array;
    });
    expect(newId({ getRandomValues })).toBe('abababab-abab-4bab-abab-abababababab');
    expect(getRandomValues).toHaveBeenCalledTimes(1);
  });

  it('falls back when randomUUID throws', () => {
    const id = newId({
      randomUUID: () => {
        throw new Error('SecurityError');
      },
      getRandomValues: (array) => array.fill(1),
    });
    expect(id).toMatch(UUID_V4);
  });

  it('still returns distinct UUIDs without any Web Crypto', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newId({})));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(UUID_V4);
  });
});
