import { describe, expect, it } from 'vitest';

import { decodeBase64 } from '../src/base64';

describe('decodeBase64', () => {
  it('decodes ASCII and UTF-8 bytes including padding cases', () => {
    expect(Array.from(decodeBase64(''))).toEqual([]);
    expect(new TextDecoder().decode(decodeBase64('YQ=='))).toBe('a');
    expect(new TextDecoder().decode(decodeBase64('YWI='))).toBe('ab');
    expect(new TextDecoder().decode(decodeBase64('YWJj'))).toBe('abc');
    expect(new TextDecoder().decode(decodeBase64('aGkK'))).toBe('hi\n');
    expect(new TextDecoder().decode(decodeBase64('4pyTIMOg'))).toBe('✓ à');
  });

  it('preserves raw non-UTF-8 and split multi-byte chunks', () => {
    // Raw bytes [0x1b, 0x5b, 0x33, 0x31, 0x6d, 0xff, 0x00]
    expect(Array.from(decodeBase64('G1szMW3/AA=='))).toEqual([0x1b, 0x5b, 0x33, 0x31, 0x6d, 0xff, 0x00]);
  });

  it('ignores whitespace and rejects malformed input', () => {
    expect(new TextDecoder().decode(decodeBase64('YW\nJj\r\n'))).toBe('abc');
    expect(() => decodeBase64('abc')).toThrow();
    expect(() => decodeBase64('ab=c')).toThrow();
    expect(() => decodeBase64('ab!c')).toThrow();
  });
});
