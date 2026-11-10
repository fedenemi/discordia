import { expect, it } from 'vitest';
import { parseMutualServersPage, parsePublicProfile } from './publicProfile';

const target = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const server = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const wire = () => ({
  user_id: target,
  name: 'Ada',
  avatar: null,
  description: 'Public biography',
});

it('copies only the target public fields, never private metadata from an unexpected response', () => {
  expect(
    parsePublicProfile(
      {
        ...wire(),
        email: 'private@example.test',
        registered_at: 'private',
        activity_preference: 'invisible',
        messages: ['private'],
      },
      target,
    ),
  ).toEqual({
    userId: target,
    displayName: 'Ada',
    avatarUrl: null,
    description: 'Public biography',
  });
});

it('rejects another target, malformed identity and oversized text while counting Unicode characters', () => {
  for (const value of [
    { ...wire(), user_id: server },
    { ...wire(), avatar: 1 },
    { ...wire(), name: '😀'.repeat(101) },
    { ...wire(), description: '😀'.repeat(501) },
    { ...wire(), user_id: target.toUpperCase() },
  ]) {
    expect(() => parsePublicProfile(value, target)).toThrow();
  }
  expect(
    parsePublicProfile(
      { ...wire(), name: '😀'.repeat(100), description: '😀'.repeat(500) },
      target,
    ).description,
  ).toHaveLength(1000);
});

it('keeps a finite minimal mutual-server page with an opaque membership cursor', () => {
  expect(
    parseMutualServersPage({
      servers: [
        {
          id: server,
          name: 'Shared',
          icon_url: null,
          owner_membership_id: target,
        },
      ],
      next_cursor: target,
    }),
  ).toEqual({
    servers: [{ id: server, name: 'Shared', iconUrl: null }],
    nextCursor: target,
  });
  expect(parseMutualServersPage({ servers: [], next_cursor: null })).toEqual({
    servers: [],
    nextCursor: null,
  });
  const item = { id: server, name: 'Shared', icon_url: null };
  for (const value of [
    { servers: [item, item], next_cursor: null },
    { servers: [item], next_cursor: 'invalid' },
    {
      servers: Array.from({ length: 26 }, (_, index) => ({
        ...item,
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      })),
      next_cursor: null,
    },
  ]) {
    expect(() => parseMutualServersPage(value)).toThrow();
  }
});
