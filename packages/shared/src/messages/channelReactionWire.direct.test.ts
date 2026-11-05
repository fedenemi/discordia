import { expect, it } from 'vitest';
import { parseReactionHistory } from './channelReactionWire';

it('accepts a live revision without treating it as a personalized reaction snapshot', () => {
  expect(parseReactionHistory({ reactions_revision: 0 })).toEqual({});
  expect(parseReactionHistory({ reactions_revision: 7 })).toEqual({});
  expect(parseReactionHistory({ reactions_revision: -1 })).toBeUndefined();
  expect(
    parseReactionHistory({ reactions: [], reactions_revision: 0 }),
  ).toEqual({ reactions: [], reactionsRevision: 0 });
  expect(parseReactionHistory({ reactions: [] })).toBeUndefined();
});
