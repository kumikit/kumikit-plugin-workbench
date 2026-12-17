import { describe, expect, it } from 'vitest';

import { extractChangedPaths } from '../src/changes';

const batch = { events: [{ path: 'src/a.rs', kind: 'modified' }, { path: 'b.txt', kind: 'created' }] };

describe('extractChangedPaths', () => {
  it('reads the paths of a files.changed bus message', () => {
    const event = {
      kind: 'bus.message',
      data: { publisher: 'kumikit.files', kind: 'files.changed', data: batch },
    };
    expect(extractChangedPaths(event)).toEqual(['src/a.rs', 'b.txt']);
  });

  it('ignores other event and message kinds', () => {
    expect(extractChangedPaths({ kind: 'pty.output', data: { kind: 'files.changed', data: batch } })).toEqual([]);
    expect(
      extractChangedPaths({ kind: 'bus.message', data: { publisher: 'kumikit.files', kind: 'other', data: batch } }),
    ).toEqual([]);
  });

  it('gives no paths for malformed messages', () => {
    expect(extractChangedPaths({ kind: 'bus.message', data: null })).toEqual([]);
    expect(extractChangedPaths({ kind: 'bus.message', data: { kind: 'files.changed' } })).toEqual([]);
    expect(
      extractChangedPaths({
        kind: 'bus.message',
        data: { kind: 'files.changed', data: { events: [{ path: 7 }, {}, null, { path: 'ok' }] } },
      }),
    ).toEqual(['ok']);
  });
});
