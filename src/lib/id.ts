// Ids for new user data (prompts, categories): random UUID v4 strings, like the
// Rust backend's. `crypto.randomUUID` only exists in secure contexts (https,
// localhost, Tauri) — the dev server opened over the LAN is not one — so this
// falls back to `crypto.getRandomValues` (available everywhere), and to
// Math.random only when there is no Web Crypto at all.

/** The part of Web Crypto `newId` uses. */
export interface RandomSource {
  randomUUID?: () => string;
  getRandomValues?: (array: Uint8Array<ArrayBuffer>) => unknown;
}

function randomBytes(source: RandomSource | undefined, count: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(count);
  if (source && typeof source.getRandomValues === 'function') {
    source.getRandomValues(bytes);
  } else {
    for (let i = 0; i < count; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

/** A new random UUID v4 (`xxxxxxxx-xxxx-4xxx-[89ab]xxx-xxxxxxxxxxxx`). */
export function newId(source: RandomSource | undefined = globalThis.crypto): string {
  if (source && typeof source.randomUUID === 'function') {
    try {
      return source.randomUUID();
    } catch {
      // e.g. a browser that exposes it but refuses outside a secure context
    }
  }
  const bytes = randomBytes(source, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
