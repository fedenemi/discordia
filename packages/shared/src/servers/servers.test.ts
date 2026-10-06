import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
} from '../auth/activeSession';
import { mockServersAdapter } from './mockServersAdapter';
import {
  useCreateChannel,
  useCreateCategory,
  useDeleteChannel,
  useCreateServer,
  useMoveChannel,
  useServerDetail,
  useServerList,
} from './hooks';
import {
  ServerError,
  normalizeCategoryName,
  normalizeChannelInput,
  serverInitials,
  validateCategoryName,
  validateChannelName,
  validateChannelTopic,
  validateServerName,
  type ServersAdapter,
  type ServerDetail,
} from './servers';

const fixture: ServerDetail = {
  id: 'server-1',
  name: 'La Taberna',
  categories: [{ id: 'category-1', name: 'Equipo' }],
  channels: [
    { id: 'text-1', name: 'general', kind: 'text', version: 1 },
    {
      id: 'voice-1',
      name: 'reuniones',
      kind: 'voice',
      categoryId: 'category-1',
      version: 3,
    },
  ],
};
const adapter = (): ServersAdapter => ({
  list: vi.fn().mockResolvedValue({ servers: [fixture], nextCursor: null }),
  open: vi.fn().mockResolvedValue(fixture),
  create: vi.fn().mockResolvedValue(fixture),
  createCategory: vi.fn().mockResolvedValue(fixture.categories[0]),
  createChannel: vi.fn().mockResolvedValue(fixture.channels[0]),
  moveChannel: vi.fn().mockResolvedValue(fixture.channels[0]),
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
  });
  it('validates category names while preserving printable capitalization', () => {
    for (const invalid of [
      '',
      '   ',
      'a'.repeat(101),
      'a\nb',
      'a\tb',
      'a\u0000b',
      'a\u00a0b',
    ]) {
      expect(validateCategoryName(invalid)).toBeTruthy();
    }
    for (const valid of [' Equipo ', 'Sala de Rol', '🎮'.repeat(100)]) {
      expect(validateCategoryName(valid)).toBeUndefined();
    }
    expect(normalizeCategoryName('  Equipo Creativo  ')).toBe(
      'Equipo Creativo',
    );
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
    await expect(
      mockServersAdapter.deleteChannel(created.id, channel.id, 'wrong'),
    ).rejects.toThrow('no coincide');
    await mockServersAdapter.deleteChannel(
      created.id,
      channel.id,
      channel.name,
    );
    expect(
      (await mockServersAdapter.open(created.id)).channels,
    ).not.toContainEqual(channel);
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
  it('models category-scoped collisions and explicit moves in the fixture', async () => {
    const created = await mockServersAdapter.create('Comunidad');
    const equipo = await mockServersAdapter.createCategory(
      created.id,
      ' Equipo ',
    );
    const proyectos = await mockServersAdapter.createCategory(
      created.id,
      'Proyectos',
    );
    expect(equipo.name).toBe('Equipo');

    const noticias = await mockServersAdapter.createChannel(created.id, {
      name: 'Noticias',
      kind: 'text',
      categoryId: equipo.id,
    });
    await expect(
      mockServersAdapter.createChannel(created.id, {
        name: 'NOTICIAS',
        kind: 'voice',
        categoryId: equipo.id,
      }),
    ).rejects.toThrow('Ya existe un canal');
    await expect(
      mockServersAdapter.createChannel(created.id, {
        name: 'NOTICIAS',
        kind: 'voice',
        categoryId: proyectos.id,
      }),
    ).resolves.toMatchObject({ categoryId: proyectos.id });

    const inGeneral = await mockServersAdapter.moveChannel(
      created.id,
      noticias.id,
      null,
      noticias.version,
    );
    expect(inGeneral).toMatchObject({
      id: noticias.id,
      version: noticias.version + 1,
    });
    expect(inGeneral.categoryId).toBeUndefined();
    const backInEquipo = await mockServersAdapter.moveChannel(
      created.id,
      noticias.id,
      equipo.id,
      inGeneral.version,
    );
    expect(backInEquipo).toMatchObject({
      categoryId: equipo.id,
      version: inGeneral.version + 1,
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
  it('retains category input after failure and submits only once while pending', async () => {
    const service = adapter();
    const created = vi.fn();
    const form = renderHook(() =>
      useCreateCategory('server-1', created, service),
    );
    await act(async () => form.result.current.submit());
    expect(service.createCategory).not.toHaveBeenCalled();

    act(() => form.result.current.setName('Equipo Creativo'));
    vi.mocked(service.createCategory).mockRejectedValueOnce(
      new ServerError('Ya existe una categoría con ese nombre.'),
    );
    await act(async () => form.result.current.submit());
    expect(form.result.current.name).toBe('Equipo Creativo');
    expect(form.result.current.error).toContain('Ya existe');

    let complete!: (category: ServerDetail['categories'][number]) => void;
    vi.mocked(service.createCategory).mockImplementation(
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
    expect(service.createCategory).toHaveBeenCalledTimes(2);
    expect(service.createCategory).toHaveBeenLastCalledWith(
      'server-1',
      'Equipo Creativo',
    );
    await act(async () => {
      complete(fixture.categories[0]);
      await pending;
    });
    expect(created).toHaveBeenCalledExactlyOnceWith(fixture.categories[0]);
  });
  it('moves with the observed version and never repeats a pending mutation', async () => {
    const service = adapter();
    const moved = vi.fn();
    let complete!: (channel: ServerDetail['channels'][number]) => void;
    vi.mocked(service.moveChannel).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const move = renderHook(() =>
      useMoveChannel('server-1', fixture.channels[1], moved, service),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = move.result.current.move(null);
      void move.result.current.move(null);
    });
    expect(service.moveChannel).toHaveBeenCalledExactlyOnceWith(
      'server-1',
      'voice-1',
      null,
      3,
    );
    await act(async () => {
      complete({
        id: fixture.channels[1].id,
        name: fixture.channels[1].name,
        kind: fixture.channels[1].kind,
        version: 4,
      });
      await pending;
    });
    expect(moved).toHaveBeenCalledOnce();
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
});
