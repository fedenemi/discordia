import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
} from '../auth/activeSession';
import { mockServersAdapter } from './mockServersAdapter';
import {
  useCreateChannel,
  useDeleteChannel,
  useCreateServer,
  useServerDetail,
  useServerList,
  useUpdateChannel,
} from './hooks';
import {
  ServerError,
  normalizeChannelInput,
  normalizeUpdateChannelInput,
  serverInitials,
  validateChannelName,
  validateChannelTopic,
  validateServerName,
  type ServersAdapter,
  type ServerDetail,
} from './servers';

const fixture: ServerDetail = {
  id: 'server-1',
  name: 'La Taberna',
  channels: [
    { id: 'text-1', name: 'general', kind: 'text' },
    { id: 'voice-1', name: 'general', kind: 'voice' },
  ],
};
const adapter = (): ServersAdapter => ({
  list: vi.fn().mockResolvedValue({ servers: [fixture], nextCursor: null }),
  open: vi.fn().mockResolvedValue(fixture),
  create: vi.fn().mockResolvedValue(fixture),
  createChannel: vi.fn().mockResolvedValue(fixture.channels[0]),
  updateChannel: vi.fn().mockResolvedValue(fixture.channels[0]),
  deleteChannel: vi.fn().mockResolvedValue(undefined),
});
beforeEach(() => {
  clearActiveSession();
  setAuthenticatedUser({ displayName: 'Demo', email: 'demo@example.test' });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  clearActiveSession();
});

describe('Server fixtures and validation', () => {
  it('matches name boundaries and keeps printable Unicode', () => {
    for (const invalid of [
      '',
      '   ',
      'a'.repeat(101),
      'a\nb',
      'a\tb',
      'a\u0000b',
      'a\u00a0b',
    ])
      expect(validateServerName(invalid)).toBeTruthy();
    for (const valid of [' Comunidad ', 'a'.repeat(100), '🎮'.repeat(100)])
      expect(validateServerName(valid)).toBeUndefined();
    expect(serverInitials(' 🎮 Comunidad ')).toBe('🎮 ');
  });
  it('matches the channel metadata validation and normalization contract', () => {
    for (const invalid of ['', '   ', 'a'.repeat(101), 'a\nb', 'a\tb']) {
      expect(validateChannelName(invalid)).toBeTruthy();
    }
    for (const valid of [' General ', 'sala de rol', '🎮'.repeat(100)]) {
      expect(validateChannelName(valid)).toBeUndefined();
    }
    expect(validateChannelTopic('línea uno\nlínea dos')).toBeUndefined();
    expect(validateChannelTopic('tema\tprivado')).toBeTruthy();
    expect(validateChannelTopic('a'.repeat(1025))).toBeTruthy();
    expect(
      normalizeChannelInput({
        name: ' General ',
        kind: 'text',
        topic: '  Charlas generales  ',
      }),
    ).toEqual({
      name: 'general',
      kind: 'text',
      topic: 'Charlas generales',
    });
    expect(
      normalizeUpdateChannelInput({
        name: ' Anuncios ',
        topic: '  Solo anuncios  ',
        version: 1,
      }),
    ).toEqual({
      name: 'anuncios',
      topic: 'Solo anuncios',
      version: 1,
    });
  });
  it('creates once, opens both channels and clears data across logout', async () => {
    expect(await mockServersAdapter.list()).toEqual({
      servers: [],
      nextCursor: null,
    });
    const created = await mockServersAdapter.create(' Mi comunidad ');
    expect(created.name).toBe('Mi comunidad');
    expect(created.channels.map((channel) => channel.kind)).toEqual([
      'text',
      'voice',
    ]);
    expect(created.channels.map((channel) => channel.name)).toEqual([
      'general',
      'general-voice',
    ]);
    expect(await mockServersAdapter.open(created.id)).toEqual(created);
    const channel = await mockServersAdapter.createChannel(created.id, {
      name: ' Noticias ',
      kind: 'text',
      topic: ' Novedades ',
    });
    expect(channel).toMatchObject({
      name: 'noticias',
      kind: 'text',
      topic: 'Novedades',
    });
    expect((await mockServersAdapter.open(created.id)).channels).toContainEqual(
      channel,
    );
    await expect(
      mockServersAdapter.createChannel(created.id, {
        name: 'NOTICIAS',
        kind: 'voice',
      }),
    ).rejects.toThrow('Ya existe un canal');
    const updated = await mockServersAdapter.updateChannel(created.id, channel.id, {
      name: 'avisos',
      topic: 'Nuevos avisos',
      version: channel.version ?? 1,
    });
    expect(updated).toMatchObject({
      name: 'avisos',
      kind: 'text',
      topic: 'Nuevos avisos',
      version: 2,
    });
    await expect(
      mockServersAdapter.updateChannel(created.id, channel.id, {
        name: 'avisos',
        version: 1,
      }),
    ).rejects.toThrow('El canal fue modificado por otra persona');
    await expect(
      mockServersAdapter.deleteChannel(created.id, channel.id, 'wrong'),
    ).rejects.toThrow('no coincide');
    await mockServersAdapter.deleteChannel(
      created.id,
      channel.id,
      updated.name,
    );
    expect(
      (await mockServersAdapter.open(created.id)).channels,
    ).not.toContainEqual(updated);
    expect((await mockServersAdapter.list()).servers).toHaveLength(1);
    clearActiveSession();
    setAuthenticatedUser({ displayName: 'Other', email: 'other@example.test' });
    expect(await mockServersAdapter.list()).toEqual({
      servers: [],
      nextCursor: null,
    });
    await expect(mockServersAdapter.open(created.id)).rejects.toThrow(
      'no está disponible',
    );
    await expect(mockServersAdapter.create('')).rejects.toThrow(
      'Ingresá un nombre',
    );
  });
  it('prevents pending writes from crossing a session boundary', async () => {
    const pending = mockServersAdapter.create('Too late');
    clearActiveSession();
    await expect(pending).rejects.toThrow('La sesión terminó');
    setAuthenticatedUser({ displayName: 'Demo', email: 'demo@example.test' });
    expect(await mockServersAdapter.list()).toEqual({
      servers: [],
      nextCursor: null,
    });
  });
});

describe('Shared server screen behavior', () => {
  it('loads navigation and recovers safely from a failure', async () => {
    const service = adapter();
    vi.mocked(service.list).mockRejectedValueOnce(
      new Error('private internal detail'),
    );
    const list = renderHook(() => useServerList(service));
    await waitFor(() =>
      expect(list.result.current.error).toContain('Intentá nuevamente'),
    );
    act(() => list.result.current.retry());
    await waitFor(() => expect(list.result.current.data).toEqual([fixture]));
    const detail = renderHook(() => useServerDetail('server-1', service));
    await waitFor(() => expect(detail.result.current.data).toEqual(fixture));
    expect(service.open).toHaveBeenCalledWith('server-1');
  });
  it('ignores a read completed after navigation away', async () => {
    let complete!: (page: {
      servers: readonly ServerDetail[];
      nextCursor: null;
    }) => void;
    const service = adapter();
    vi.mocked(service.list).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const list = renderHook(() => useServerList(service));
    list.unmount();
    await act(async () => complete({ servers: [fixture], nextCursor: null }));
  });
  it('appends the next bounded page without losing the first', async () => {
    const second = { ...fixture, id: 'server-2', name: 'Otra comunidad' };
    const service = adapter();
    vi.mocked(service.list)
      .mockResolvedValueOnce({ servers: [fixture], nextCursor: 'cursor-1' })
      .mockResolvedValueOnce({ servers: [second], nextCursor: null });

    const list = renderHook(() => useServerList(service));
    await waitFor(() =>
      expect(list.result.current.nextCursor).toBe('cursor-1'),
    );
    await act(async () => list.result.current.loadMore());

    expect(list.result.current.data).toEqual([fixture, second]);
    expect(list.result.current.nextCursor).toBeNull();
    expect(service.list).toHaveBeenLastCalledWith('cursor-1');
  });
  it('discards an old next page when the list is refreshed', async () => {
    let completeMore!: (page: {
      servers: readonly ServerDetail[];
      nextCursor: null;
    }) => void;
    const first = { servers: [fixture], nextCursor: 'cursor-1' };
    const service = adapter();
    vi.mocked(service.list)
      .mockResolvedValueOnce(first)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            completeMore = resolve;
          }),
      )
      .mockResolvedValueOnce(first);

    const list = renderHook(() => useServerList(service));
    await waitFor(() =>
      expect(list.result.current.nextCursor).toBe('cursor-1'),
    );
    act(() => {
      void list.result.current.loadMore();
    });
    await waitFor(() => expect(list.result.current.loadingMore).toBe(true));
    act(() => list.result.current.retry());
    await waitFor(() => expect(list.result.current.loadingMore).toBe(false));
    await act(async () =>
      completeMore({
        servers: [{ ...fixture, id: 'stale' }],
        nextCursor: null,
      }),
    );
    expect(list.result.current.data).toEqual([fixture]);
  });
  it('validates before sending, retains failed input and blocks duplicate submits', async () => {
    const service = adapter();
    const created = vi.fn();
    const form = renderHook(() => useCreateServer(created, service));
    await act(async () => form.result.current.submit());
    expect(service.create).not.toHaveBeenCalled();
    act(() => form.result.current.setName('La Taberna'));
    vi.mocked(service.create).mockRejectedValueOnce(
      new ServerError('Reintentá más tarde.'),
    );
    await act(async () => form.result.current.submit());
    expect(form.result.current.name).toBe('La Taberna');
    expect(form.result.current.error).toBe('Reintentá más tarde.');
    let complete!: (item: ServerDetail) => void;
    vi.mocked(service.create).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = form.result.current.submit();
      void form.result.current.submit();
    });
    expect(service.create).toHaveBeenCalledTimes(2);
    expect(form.result.current.busy).toBe(true);
    await act(async () => {
      complete(fixture);
      await pending;
    });
    expect(created).toHaveBeenCalledExactlyOnceWith(fixture);
  });
  it('does not navigate when creation finishes after unmount', async () => {
    const service = adapter();
    const created = vi.fn();
    let complete!: (item: ServerDetail) => void;
    vi.mocked(service.create).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const form = renderHook(() => useCreateServer(created, service));
    act(() => form.result.current.setName('La Taberna'));
    let pending!: Promise<void>;
    act(() => {
      pending = form.result.current.submit();
    });
    form.unmount();
    await act(async () => {
      complete(fixture);
      await pending;
    });
    expect(created).not.toHaveBeenCalled();
  });
  it('validates channel metadata and prevents duplicate submissions', async () => {
    const service = adapter();
    const created = vi.fn();
    const form = renderHook(() =>
      useCreateChannel('server-1', created, service),
    );
    await act(async () => form.result.current.submit());
    expect(service.createChannel).not.toHaveBeenCalled();

    act(() => {
      form.result.current.setName('Noticias');
      form.result.current.setKind('voice');
      form.result.current.setTopic('Anuncios importantes');
    });
    vi.mocked(service.createChannel).mockRejectedValueOnce(
      new ServerError('Ya existe un canal con ese nombre.'),
    );
    await act(async () => form.result.current.submit());
    expect(form.result.current.error).toContain('Ya existe');
    expect(form.result.current.name).toBe('Noticias');

    let complete!: (channel: ServerDetail['channels'][number]) => void;
    vi.mocked(service.createChannel).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = form.result.current.submit();
      void form.result.current.submit();
    });
    expect(service.createChannel).toHaveBeenCalledTimes(2);
    expect(service.createChannel).toHaveBeenLastCalledWith('server-1', {
      name: 'Noticias',
      kind: 'voice',
      topic: 'Anuncios importantes',
    });
    await act(async () => {
      complete(fixture.channels[1]);
      await pending;
    });
    expect(created).toHaveBeenCalledExactlyOnceWith(fixture.channels[1]);
  });
  it('requires the typed name and sends only one deletion while pending', async () => {
    const service = adapter();
    const deleted = vi.fn();
    const form = renderHook(() =>
      useDeleteChannel('server-1', fixture.channels[0], deleted, service),
    );
    await act(async () => form.result.current.submit());
    expect(service.deleteChannel).not.toHaveBeenCalled();
    expect(form.result.current.error).toContain('nombre exacto');

    act(() => form.result.current.setConfirmation('general'));
    let complete!: () => void;
    vi.mocked(service.deleteChannel).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = form.result.current.submit();
      void form.result.current.submit();
    });
    expect(service.deleteChannel).toHaveBeenCalledExactlyOnceWith(
      'server-1',
      'text-1',
      'general',
    );
    await act(async () => {
      complete();
      await pending;
    });
    expect(deleted).toHaveBeenCalledOnce();
  });
  it('validates channel updates, checks for changes, and sends the optimistic version', async () => {
    const service = adapter();
    const updated = vi.fn();
    const channel = { ...fixture.channels[0], topic: 'Original topic', version: 1 };
    const form = renderHook(() =>
      useUpdateChannel('server-1', channel, updated, service),
    );
    // Initial submission without changes is rejected as no-op
    await act(async () => form.result.current.submit());
    expect(service.updateChannel).not.toHaveBeenCalled();
    expect(form.result.current.error).toBe('No hay cambios para guardar.');

    // Invalid name
    act(() => form.result.current.setName('   '));
    await act(async () => form.result.current.submit());
    expect(service.updateChannel).not.toHaveBeenCalled();
    expect(form.result.current.nameError).toBeTruthy();

    // Valid update with optimistic version
    act(() => {
      form.result.current.setName('nuevo-general');
      form.result.current.setTopic('Nuevo topic');
    });
    let complete!: (ch: ServerDetail['channels'][number]) => void;
    vi.mocked(service.updateChannel).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = form.result.current.submit();
      void form.result.current.submit(); // double-submit check
    });
    expect(service.updateChannel).toHaveBeenCalledTimes(1);
    expect(service.updateChannel).toHaveBeenLastCalledWith('server-1', 'text-1', {
      name: 'nuevo-general',
      topic: 'Nuevo topic',
      version: 1,
    });
    const updatedChannel = { ...channel, name: 'nuevo-general', topic: 'Nuevo topic', version: 2 };
    await act(async () => {
      complete(updatedChannel);
      await pending;
    });
    expect(updated).toHaveBeenCalledExactlyOnceWith(updatedChannel);
  });
});
