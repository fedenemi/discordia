import { describe, expect, it } from 'vitest';
import {
  mergeDirectRows,
  parseDirectRow,
  parseDirectSummary,
  sequence,
} from './protocol';
import { id, me, row, summary } from './fixtures.test-support';
describe('private wire validation and revisions', () => {
  it.each(['0', '9007199254740993', '9223372036854775807'])(
    'preserves exact sequence %s',
    (value) => expect(sequence(value)).toBe(value),
  );
  it.each([1, -1, '01', '-1', '9223372036854775808', '1.0', ''])(
    'rejects noncanonical or overflowing sequence %s',
    (value) => expect(() => sequence(value)).toThrow(),
  );
  it('accepts high sequence messages and rejects foreign participants', () => {
    expect(parseDirectRow(row('9007199254740993'), me).sequence).toBe(
      '9007199254740993',
    );
    expect(() => parseDirectRow(row(), id(7))).toThrow();
    expect(() =>
      parseDirectSummary({ ...summary(), participants: [me, me] }, me),
    ).toThrow();
  });
  it.each([
    { content: null },
    { revision: -1 },
    { sequence: '0' },
    { content: ' ' },
    { content: '\0' },
    { content: 'x'.repeat(2001) },
    { edited_at: 'bad' },
    { author_id: id(2) },
    { created_at: null },
  ])('rejects malformed message %j', (patch) =>
    expect(() => parseDirectRow({ ...row(), ...patch }, me)).toThrow(),
  );
  it('merges ACK, live and stale revisions once and keeps tombstones', () => {
    let rows = mergeDirectRows([], row());
    rows = mergeDirectRows(rows, row());
    rows = mergeDirectRows(rows, { ...row('1', 2), content: 'Edited' });
    rows = mergeDirectRows(rows, row('1', 1));
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toBe('Edited');
    rows = mergeDirectRows(rows, {
      ...row('1', 3),
      content: null,
      deleted_at: '2026-11-03T12:02:00Z',
    });
    expect(mergeDirectRows(rows, row('1', 4))[0].content).toBeNull();
  });
  it('rejects identity collisions and orders high positions exactly', () => {
    const first = row('9007199254740992'),
      second = row('9007199254740993');
    expect(mergeDirectRows([second], first).map((row) => row.sequence)).toEqual(
      [first.sequence, second.sequence],
    );
    expect(() => mergeDirectRows([first], { ...first, id: id(9) })).toThrow();
    expect(() =>
      mergeDirectRows([first], { ...first, sequence: '1' }),
    ).toThrow();
  });
});
