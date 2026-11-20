import { describe, expect, it } from 'vitest';

import { callNoticeIdentifiers, presentedTag } from './pushModel';

const call = '39600000-0000-4000-8000-000000000002';
const foreign = (tag: string | undefined, id = 0) =>
  `expo-notifications://foreign_notifications?${tag === undefined ? '' : `tag=${tag}&`}id=${id}`;

describe('presented call notices', () => {
  it('reads the tag of a system-displayed notification', () => {
    expect(presentedTag(foreign(call))).toBe(call);
    expect(presentedTag(foreign('a%20b'))).toBe('a b');
    expect(
      presentedTag(`expo-notifications://foreign_notifications?id=3&tag=${call}`),
    ).toBe(call);
  });

  it('finds no tag in untagged, malformed or app-built notifications', () => {
    expect(presentedTag(foreign(undefined))).toBeUndefined();
    expect(presentedTag(foreign(''))).toBeUndefined();
    expect(presentedTag(foreign('%E0%A4%A'))).toBeUndefined();
    expect(presentedTag(call)).toBeUndefined();
    expect(presentedTag(`https://example.test/?tag=${call}`)).toBeUndefined();
  });

  it('selects only the notices of the given call', () => {
    const other = '39600000-0000-4000-8000-000000000009';
    const shown = [foreign(call), foreign(other), foreign(undefined, 7), call];
    expect(callNoticeIdentifiers(shown, call)).toEqual([foreign(call)]);
    expect(callNoticeIdentifiers(shown, 'missing')).toEqual([]);
  });
});
