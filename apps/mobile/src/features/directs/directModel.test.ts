import type { DirectMessage, NotificationHistoryItem } from '@discordia/shared';
import { describe, expect, it } from 'vitest';

import {
  canSend,
  connectionNotice,
  describeHistoryItem,
  messageActions,
} from './directModel';

const ready = {
  draft: 'hola',
  fileCount: 0,
  pending: false,
  uncertain: false,
  connection: 'connected' as const,
};

const message: DirectMessage = {
  id: 'm1',
  author: 'Vos',
  content: 'hola',
  own: true,
};

describe('direct conversation rules', () => {
  it('describes every non-live connection state', () => {
    expect(connectionNotice('connected')).toBeUndefined();
    expect(connectionNotice('connecting')).toBe('Conectando…');
    expect(connectionNotice('recovering')).toContain('Recuperando');
    expect(connectionNotice('disconnected')).toContain('Sin conexión');
  });

  it('allows sending text or files only on a settled live connection', () => {
    expect(canSend(ready)).toBe(true);
    expect(canSend({ ...ready, draft: '   ' })).toBe(false);
    expect(canSend({ ...ready, draft: '', fileCount: 2 })).toBe(true);
    expect(canSend({ ...ready, pending: true })).toBe(false);
    // An unconfirmed delivery must be resolved first, or it could be duplicated.
    expect(canSend({ ...ready, uncertain: true })).toBe(false);
    expect(canSend({ ...ready, connection: 'recovering' })).toBe(false);
  });

  it('offers edit and delete only on own, settled messages', () => {
    expect(messageActions(message)).toEqual(['copy', 'edit', 'delete']);
    expect(messageActions({ ...message, own: false })).toEqual(['copy']);
    expect(messageActions({ ...message, deleted: true })).toEqual([]);
    expect(messageActions({ ...message, pending: true })).toEqual([]);
    expect(messageActions({ ...message, content: '' })).toEqual(['edit', 'delete']);
  });
});

describe('notification centre rows', () => {
  const names = {
    users: new Map([['u2', 'Ana']]),
    servers: new Map([['s1', 'Ajedrez']]),
  };
  const base = { id: 'n1', sequence: '1', createdAt: '2026-11-17T10:00:00Z' };

  it('names the author of a direct message, with a neutral fallback', () => {
    const item: NotificationHistoryItem = {
      ...base,
      kind: 'direct',
      conversationId: 'c1',
      authorId: 'u2',
    };
    expect(describeHistoryItem(item, names).title).toBe('Ana te escribió');
    expect(describeHistoryItem({ ...item, authorId: 'u9' }, names).title).toBe(
      'Alguien te escribió',
    );
  });

  it('names the server of a mention when it is known', () => {
    const item: NotificationHistoryItem = {
      ...base,
      kind: 'mention',
      serverId: 's1',
      channelId: 'c1',
    };
    expect(describeHistoryItem(item, names)).toMatchObject({
      icon: 'at',
      title: 'Te mencionaron en Ajedrez',
    });
    expect(describeHistoryItem({ ...item, serverId: 's9' }, names).title).toBe(
      'Te mencionaron',
    );
  });
});
