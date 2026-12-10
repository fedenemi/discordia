import type {
  ServerDetail,
  ServerUnreadSnapshot,
  useNotificationMutes,
} from '@discordia/shared';
import { describe, expect, it, vi } from 'vitest';

import type { MenuItem } from '../../design/overlays';
import { channelItems, notificationItems, serverItems } from './menus';
import {
  categoryMove,
  channelMove,
  currentMode,
  flatChannels,
  groupChannels,
  neighbour,
  railServers,
} from './navigation';
import { filterEntries, type SwitcherEntry } from './QuickSwitcher';
import { invitationTokenFrom } from './ServerDialogs';

const detail: ServerDetail = {
  id: 's1',
  name: 'Ajedrez',
  ownerMembershipId: 'm1',
  orderVersion: '4',
  categories: [
    { id: 'k2', name: 'Torneos', position: 1 },
    { id: 'k1', name: 'Proyecto', position: 0 },
  ],
  channels: [
    { id: 'c2', name: 'anuncios', kind: 'text', position: 1, version: 1 },
    { id: 'c1', name: 'general', kind: 'text', position: 0, version: 1 },
    { id: 'c3', name: 'voz', kind: 'voice', position: 2, version: 1 },
    {
      id: 'c4',
      name: 'frontend',
      kind: 'text',
      categoryId: 'k1',
      position: 0,
      version: 3,
    },
  ],
};

const snapshot: ServerUnreadSnapshot = {
  serverId: 's1',
  hasUnread: true,
  unreadChannelIds: ['c1', 'c2'],
  alertState: {
    membershipId: 'm1',
    serverMuted: false,
    mutedChannelIds: ['c2'],
    channelSequences: {},
    preferences: { server: 'mentions', channels: { c4: 'none' } },
  },
  mentionState: { membershipId: 'm1', channelSequences: { c1: '7' } },
};

const categories = groupChannels(detail, snapshot);

describe('sidebar grouping', () => {
  it('puts General first and sorts groups and channels by position', () => {
    expect(categories.map((category) => category.name)).toEqual([
      'General',
      'Proyecto',
      'Torneos',
    ]);
    expect(flatChannels(categories).map((channel) => channel.id)).toEqual([
      'c1',
      'c2',
      'c3',
      'c4',
    ]);
  });

  it('marks unread, mentions and mutes per channel', () => {
    const [general, muted] = categories[0].channels;
    expect(general).toMatchObject({ unread: true, mentioned: true });
    // A muted channel keeps no unread marker.
    expect(muted).toMatchObject({ muted: true, unread: false });
  });

  it('summarises a server for the rail and hides unread when muted', () => {
    expect(railServers([detail], { s1: snapshot })[0]).toMatchObject({
      unread: true,
      mentioned: true,
    });
    const mutedServer = {
      ...snapshot,
      alertState: { ...snapshot.alertState!, serverMuted: true },
    };
    expect(railServers([detail], { s1: mutedServer })[0].unread).toBe(false);
    expect(railServers([detail], {})[0]).toMatchObject({ unread: false });
  });

  it('reads the effective notification mode', () => {
    expect(currentMode(snapshot)).toBe('mentions');
    expect(currentMode(snapshot, 'c4')).toBe('none');
    expect(currentMode(snapshot, 'c1')).toBe('mentions');
    expect(currentMode(undefined)).toBe('all');
  });
});

describe('ordering commands', () => {
  it('accounts for the moved channel when dropping lower in its group', () => {
    expect(channelMove(categories, 'c1', null, 2)).toMatchObject({
      resourceId: 'c1',
      categoryId: null,
      position: 1,
    });
    expect(channelMove(categories, 'c3', null, 0)).toMatchObject({
      position: 0,
    });
  });

  it('ignores a drop that changes nothing or has no target', () => {
    expect(channelMove(categories, 'c1', null, 0)).toBeUndefined();
    expect(channelMove(categories, 'c1', null, 1)).toBeUndefined();
    expect(channelMove(categories, 'c1', 'missing', 0)).toBeUndefined();
  });

  it('moves a channel into another category', () => {
    expect(channelMove(categories, 'c1', 'k1', 1)).toEqual({
      resourceType: 'channel',
      resourceId: 'c1',
      categoryId: 'k1',
      position: 1,
    });
  });

  it('moves categories by one place within the stored ones', () => {
    expect(categoryMove(categories, 'k1', 1)).toEqual({
      resourceType: 'category',
      resourceId: 'k1',
      position: 1,
    });
    expect(categoryMove(categories, 'k1', -1)).toBeUndefined();
    expect(categoryMove(categories, 'k2', 1)).toBeUndefined();
  });

  it('wraps keyboard navigation around the list', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(neighbour(items, 'c', 1)?.id).toBe('a');
    expect(neighbour(items, 'a', -1)?.id).toBe('c');
    expect(neighbour(items, undefined, 1)?.id).toBe('a');
    expect(neighbour(items, undefined, -1)?.id).toBe('c');
    expect(neighbour([], 'a', 1)).toBeUndefined();
  });
});

function mutes(overrides = {}) {
  return {
    available: true,
    preferencesAvailable: true,
    pending: false,
    setMuted: vi.fn(),
    setPreference: vi.fn(),
    ...overrides,
  } as unknown as ReturnType<typeof useNotificationMutes>;
}

function context(overrides = {}) {
  return {
    detail,
    categories,
    snapshot,
    mutes: mutes(),
    openDialog: vi.fn(),
    reorder: vi.fn(),
    markAllRead: vi.fn(),
    ...overrides,
  };
}

const labelled = (items: MenuItem[], label: string) =>
  items.find((item) => item.label === label)!;

describe('menus', () => {
  it('toggles the server mute and marks the current mode', () => {
    const state = mutes();
    const items = notificationItems({ mutes: state, snapshot });
    labelled(items, 'Silenciar servidor').onSelect();
    expect(state.setMuted).toHaveBeenCalledWith(undefined, true);
    expect(labelled(items, 'Notificar: Solo menciones').checked).toBe(true);
    labelled(items, 'Notificar: Nada').onSelect();
    expect(state.setPreference).toHaveBeenCalledWith(undefined, 'none');
  });

  it('lets a channel follow the server again', () => {
    const state = mutes();
    const items = notificationItems({ mutes: state, snapshot }, 'c4');
    expect(labelled(items, 'Notificar: Nada').checked).toBe(true);
    labelled(items, 'Notificar: igual que el servidor').onSelect();
    expect(state.setPreference).toHaveBeenCalledWith('c4', null);
    expect(
      labelled(
        notificationItems({ mutes: state, snapshot }, 'c2'),
        'Dejar de silenciar canal',
      ),
    ).toBeDefined();
  });

  it('disables notification entries that the backend does not offer', () => {
    const items = notificationItems({
      mutes: mutes({ available: false, preferencesAvailable: false }),
      snapshot,
    });
    expect(items.every((item) => item.disabled)).toBe(true);
  });

  it('builds channel actions, including moves and deletion', () => {
    const ctx = context();
    const items = channelItems(ctx, 'c1');
    expect(labelled(items, 'Mover arriba').disabled).toBe(true);
    labelled(items, 'Mover abajo').onSelect();
    expect(ctx.reorder).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'c1', position: 1 }),
    );
    labelled(items, 'Mover a Proyecto').onSelect();
    expect(ctx.reorder).toHaveBeenLastCalledWith(
      expect.objectContaining({ categoryId: 'k1', position: 1 }),
    );
    labelled(items, 'Eliminar canal').onSelect();
    expect(ctx.openDialog).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'delete-channel' }),
    );
    expect(channelItems(ctx, 'missing')).toEqual([]);
  });

  it('hides deletion when the server says it is not allowed', () => {
    const ctx = context({ detail: { ...detail, canDeleteChannels: false } });
    expect(
      channelItems(ctx, 'c1').some((item) => item.label === 'Eliminar canal'),
    ).toBe(false);
  });

  it('offers server-wide actions from the title menu', () => {
    const ctx = context();
    const items = serverItems(ctx);
    labelled(items, 'Marcar todo como leído').onSelect();
    expect(ctx.markAllRead).toHaveBeenCalled();
    labelled(items, 'Salir del servidor').onSelect();
    expect(ctx.openDialog).toHaveBeenCalledWith({ kind: 'leave' });
  });
});

describe('quick switcher and invitations', () => {
  const entry = (label: string): SwitcherEntry => ({
    id: label,
    label,
    hint: '',
    icon: 'hash',
    onSelect: () => undefined,
  });

  it('matches without accents or case and ranks prefixes first', () => {
    const entries = [entry('la-música'), entry('Música'), entry('general')];
    expect(filterEntries(entries, 'MUSI').map((item) => item.label)).toEqual([
      'Música',
      'la-música',
    ]);
    expect(filterEntries(entries, '  ')).toHaveLength(3);
  });

  it('accepts an invitation link or a bare token', () => {
    const token = 'a'.repeat(43);
    expect(invitationTokenFrom(` ${token} `)).toBe(token);
    expect(invitationTokenFrom(`https://app.test/invite#token=${token}`)).toBe(
      token,
    );
    expect(invitationTokenFrom('not-a-token')).toBeUndefined();
  });
});
