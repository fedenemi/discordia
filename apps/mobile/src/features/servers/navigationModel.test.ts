import type { ServerCategory, ServerChannel } from '@discordia/shared';
import { describe, expect, it } from 'vitest';

import { channelStep, groupChannels, parseInvitationInput } from './navigationModel';

const channel = (id: string, position: number, categoryId?: string): ServerChannel => ({
  id,
  name: id,
  kind: 'text',
  position,
  version: 1,
  ...(categoryId ? { categoryId } : {}),
});

const categories: ServerCategory[] = [
  { id: 'k2', name: 'Proyecto', position: 1 },
  { id: 'k1', name: 'Anuncios', position: 0 },
];

const detail = {
  categories,
  channels: [
    channel('b', 1),
    channel('a', 0),
    channel('d', 1, 'k2'),
    channel('c', 0, 'k2'),
    channel('orphan', 5, 'hidden'),
  ],
};

describe('channel grouping', () => {
  it('lists General first, then categories and channels by position', () => {
    const groups = groupChannels(detail);
    expect(groups.map(group => group.name)).toEqual(['General', 'Anuncios', 'Proyecto']);
    expect(groups[0].channels.map(item => item.id)).toEqual(['a', 'b', 'orphan']);
    expect(groups[1].channels).toEqual([]);
    expect(groups[2].channels.map(item => item.id)).toEqual(['c', 'd']);
  });

  it('keeps an empty General group for a new server', () => {
    expect(groupChannels({ categories: [], channels: [] })).toEqual([
      { id: null, name: 'General', channels: [] },
    ]);
  });
});

describe('channel step', () => {
  it('moves one place inside the same group', () => {
    expect(channelStep(detail, 'd', 'up')).toEqual({
      resourceType: 'channel',
      resourceId: 'd',
      categoryId: 'k2',
      position: 0,
    });
    expect(channelStep(detail, 'a', 'down')).toMatchObject({
      categoryId: null,
      position: 1,
    });
  });

  it('has no move at either end or for an unknown channel', () => {
    expect(channelStep(detail, 'a', 'up')).toBeUndefined();
    expect(channelStep(detail, 'd', 'down')).toBeUndefined();
    expect(channelStep(detail, 'missing', 'up')).toBeUndefined();
  });
});

describe('invitation input', () => {
  const token = 'A'.repeat(43);

  it('accepts a link, a fragment and a bare token', () => {
    expect(parseInvitationInput(`https://app.test/invite#token=${token}`)).toBe(token);
    expect(parseInvitationInput(`  #token=${token} `)).toBe(token);
    expect(parseInvitationInput(token)).toBe(token);
  });

  it('rejects anything else', () => {
    expect(parseInvitationInput('')).toBeUndefined();
    expect(parseInvitationInput('hola')).toBeUndefined();
    expect(
      parseInvitationInput(`https://app.test/invite?token=${token}`),
    ).toBeUndefined();
  });
});
