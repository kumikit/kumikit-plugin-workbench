/**
 * Pure standard base64 decoder for `pty.output` event payloads.
 * Preserves arbitrary raw bytes and split multi-byte UTF-8 sequences without loss.
 */

const LOOKUP = new Int16Array(128).fill(-1);
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
for (let i = 0; i < ALPHABET.length; i++) {
  LOOKUP[ALPHABET.charCodeAt(i)] = i;
}

/** Decodes a standard base64 string into raw bytes. Ignores ASCII whitespace. */
export function decodeBase64(input: string): Uint8Array {
  const clean = input.replace(/[\r\n\t ]+/g, '');
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 !== 0) {
    throw new Error('invalid base64 length');
  }

  let pad = 0;
  if (clean.endsWith('==')) pad = 2;
  else if (clean.endsWith('=')) pad = 1;

  const outLen = (clean.length / 4) * 3 - pad;
  const out = new Uint8Array(outLen);
  let o = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    const c3 = clean.charCodeAt(i + 3);

    const v0 = c0 < 128 ? LOOKUP[c0]! : -1;
    const v1 = c1 < 128 ? LOOKUP[c1]! : -1;
    const isLast = i + 4 === clean.length;
    const p2 = isLast && c2 === 61;
    const p3 = isLast && c3 === 61;
    const v2 = p2 ? 0 : c2 < 128 ? LOOKUP[c2]! : -1;
    const v3 = p3 ? 0 : c3 < 128 ? LOOKUP[c3]! : -1;

    if (v0 < 0 || v1 < 0 || (!p2 && v2 < 0) || (!p3 && v3 < 0) || (p2 && !p3)) {
      throw new Error('invalid base64 character');
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[o++] = (triple >> 16) & 0xff;
    if (!p2) out[o++] = (triple >> 8) & 0xff;
    if (!p3) out[o++] = triple & 0xff;
  }

  return out;
}
