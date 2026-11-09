import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { session } from './messageSearch.testFixtures';
import {
  emptyMentionDraft,
  detectMentionTrigger,
  replaceMentionText,
  selectMention,
  serializeMentionDraft,
  updateMentionText,
  validateMentionContent,
} from './mentionComposer';
import {
  messageMentionSegments,
  mentionKey,
  mentionOccurrences,
  parseMessageMentions,
} from './mentions';
import { parseChannelMessage } from './channelMessageWire';
import { useMentionComposer } from './useMentionComposer';
import {
  mentionUser as user,
  mentionRole as role,
  mentionUserId as id,
  mentionMessageFixture as message,
} from './mentions.testFixtures';
import { useChannelMessages } from './useChannelMessages';
import {
  ChannelMessagesError,
  type ChannelMessagesAdapter,
} from './channelMessages';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('serializes selected names while cursor and reference offsets stay in UTF-16', () => {
  let draft = updateMentionText(emptyMentionDraft(), '😀 Hola ');
  draft = selectMention(draft, user, 'Lucía 🚀');
  expect(draft.cursor).toBe(draft.text.length);
  expect(serializeMentionDraft(draft)).toBe(`😀 Hola <@${id}>`);
  draft = replaceMentionText(draft, 0, 0, '👩🏽‍💻');
  expect(draft.references[0].start).toBe('👩🏽‍💻😀 Hola '.length);
  const inside = draft.references[0].start + 2;
  draft = replaceMentionText(draft, inside, inside, 'x');
  expect(draft.references).toEqual([]);
  expect(serializeMentionDraft(draft)).toBe(draft.text);
});

it('preserves untouched references at edges and demotes only intersected ranges', () => {
  let draft = selectMention(emptyMentionDraft(), user, 'A');
  draft = replaceMentionText(draft, draft.cursor, draft.cursor, ' ');
  draft = selectMention(draft, role, 'R');
  const moved = replaceMentionText(draft, 0, 0, 'abc');
  expect(moved.references.map((ref) => ref.start)).toEqual([3, 6]);
  expect(
    updateMentionText(moved, moved.text.replace('@A', '@B')).references,
  ).toHaveLength(1);
  expect(replaceMentionText(moved, 3, 5, '').references).toHaveLength(1);
  expect(() => replaceMentionText(draft, -1, 0, '')).toThrow(RangeError);
});

it('counts serialized Unicode characters and all distinct raw or selected targets', () => {
  expect(validateMentionContent('😀'.repeat(2000))).toBeUndefined();
  expect(validateMentionContent('😀'.repeat(2001))).toBeTruthy();
  expect(validateMentionContent(` <@${id}>`.repeat(21))).toBeUndefined();
  const targets = Array.from(
    { length: 21 },
    (_, i) => `<@10000000-0000-4000-8000-${String(i).padStart(12, '0')}>`,
  );
  expect(validateMentionContent(targets.join(' '))).toContain('20');
  const draft = selectMention(
    updateMentionText(emptyMentionDraft(), 'a'.repeat(1980)),
    user,
    'A',
  );
  expect(draft.text.length).toBeLessThan(2000);
  expect(validateMentionContent(serializeMentionDraft(draft))).toContain(
    '2000',
  );
});

it.each([
  'correo@everyone',
  '@@everyone',
  '@everyone.com',
  'ñ@everyone',
  '@everyoneñ',
  '９@everyone',
  '@everyone９',
])('keeps provider-excluded everyone token plain: %s', (text) =>
  expect(mentionOccurrences(text)).toEqual([]),
);
it.each(['@everyone', '(@everyone)', '😀@everyone!', '@everyone.'])(
  'recognizes independent everyone: %s',
  (text) => expect(mentionOccurrences(text)).toHaveLength(1),
);

it('formats only approved targets, retains UUID fallbacks and removes formatting on edit/deletion', () => {
  const names = new Map([[mentionKey(user), 'Lucía']]);
  expect(messageMentionSegments(message, names)).toEqual([
    { kind: 'text', text: 'Hola ' },
    { kind: 'mention', text: '@Lucía', target: user },
    { kind: 'text', text: ' @everyone' },
  ]);
  expect(messageMentionSegments(message)[1]).toMatchObject({ text: `@${id}` });
  expect(messageMentionSegments({ ...message, mentions: [] })).toEqual([
    { kind: 'text', text: message.content },
  ]);
  expect(messageMentionSegments({ ...message, content: null })).toEqual([]);
  const context = {
    serverId: message.serverId,
    channelId: message.channelId,
    userId: message.authorId,
  };
  const wire = {
    id: message.id,
    server_id: message.serverId,
    channel_id: message.channelId,
    author_id: message.authorId,
    client_message_id: message.clientMessageId,
    sequence: 1,
    content: message.content,
    created_at: message.createdAt,
  };
  expect(parseChannelMessage(wire, context)?.mentions).toEqual([]);
  expect(
    parseChannelMessage(
      { ...wire, mentions: [{ kind: 'user', target_id: id }] },
      context,
    )?.mentions,
  ).toEqual([user]);
  expect(
    parseChannelMessage(
      {
        ...wire,
        revision: 1,
        deleted_at: message.createdAt,
        content: null,
        mentions: [{ kind: 'user', target_id: id }],
      },
      context,
    ),
  ).toBeUndefined();
});

it.each([
  null,
  [{ kind: 'user' }],
  [{ kind: 'role', target_id: 'bad' }],
  [{ kind: 'everyone', target_id: id }],
  [{ kind: 'everyone' }, { kind: 'everyone' }],
])('rejects malformed authority %j', (value) =>
  expect(parseMessageMentions(value)).toBeUndefined(),
);

it('masks draft on scope/login replacement, fences old handlers and retains it on token refresh', () => {
  const hook = renderHook(({ scope }) => useMentionComposer(scope), {
    initialProps: { scope: 'channel-a' },
  });
  act(() => hook.result.current.select(user, 'A'));
  act(() => setActiveSession({ ...session, accessToken: 'rotated' }));
  expect(hook.result.current.serialized).toBe(`<@${id}>`);
  const retired = hook.result.current;
  hook.rerender({ scope: 'channel-b' });
  expect(hook.result.current.text).toBe('');
  act(() => retired.setText('late private text'));
  expect(hook.result.current.text).toBe('');
  act(() => hook.result.current.select(role, 'Role'));
  act(() => clearActiveSession());
  expect(hook.result.current.references).toEqual([]);
});

it('keeps connection, selected references and stable send identity after mentions_unavailable', async () => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(new ChannelMessagesError('', 'mentions_unavailable'))
    .mockImplementation(async (command) => ({
      ...message,
      own: true,
      serverId: command.serverId,
      channelId: command.channelId,
      clientMessageId: command.clientMessageId,
      content: command.content,
    }));
  const close = vi.fn();
  const adapter: ChannelMessagesAdapter = {
    loadHistory: async () => ({ messages: [] }),
    connect: async (_context, listener) => {
      listener.onStatus('connected');
      return { send, close };
    },
  };
  const uuid = vi.fn(() => 'stable-client-id');
  const hook = renderHook(() =>
    useChannelMessages(message.serverId, message.channelId, adapter, uuid),
  );
  await waitFor(() => expect(hook.result.current.status).toBe('connected'));
  act(() => hook.result.current.mentionComposer.select(user, 'A'));
  await act(() => hook.result.current.send());
  expect(hook.result.current.status).toBe('connected');
  expect(hook.result.current.draft).toBe('@A');
  expect(hook.result.current.mentionComposer.references).toHaveLength(1);
  expect(hook.result.current.error).toContain('menciones');
  expect(close).not.toHaveBeenCalled();
  await act(() => hook.result.current.send());
  expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
  expect(send.mock.calls[1][0].content).toBe(`<@${id}>`);
  expect(uuid).toHaveBeenCalledTimes(1);
  expect(hook.result.current.draft).toBe('');
});

it('detects mention trigger at cursor position with prefix queries', () => {
  expect(detectMentionTrigger('', 0)).toBeNull();
  expect(detectMentionTrigger('@', 1)).toEqual({
    start: 0,
    end: 1,
    query: '',
  });
  expect(detectMentionTrigger('hola @', 6)).toEqual({
    start: 5,
    end: 6,
    query: '',
  });
  expect(detectMentionTrigger('hola @ari', 9)).toEqual({
    start: 5,
    end: 9,
    query: 'ari',
  });
  expect(detectMentionTrigger('user@example.com', 16)).toBeNull();
  expect(detectMentionTrigger('hola @ariel como va', 19)).toBeNull();
  expect(detectMentionTrigger('hola @ariel como va', 11)).toEqual({
    start: 5,
    end: 11,
    query: 'ariel',
  });
  expect(detectMentionTrigger('test', -1)).toBeNull();
  expect(detectMentionTrigger('test', 10)).toBeNull();
});
