import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
} from '../auth/activeSession';
import { mockServersAdapter } from './mockServersAdapter';
import {
  useCreateChannel,
  useCreateServer,
  useServerDetail,
  useServerList,
} from './hooks';
import {
  ServerError,
  serverInitials,
  validateChannelName,
  validateServerName,
  type ServersAdapter,
  type ServerDetail,
} from './servers';

const fixture: ServerDetail = {
  id: 'server-1',
  name: 'La Taberna',
  canCreateChannels: true,
  channels: [
    { id: 'text-1', name: 'general', kind: 'text' },
    { id: 'voice-1', name: 'general', kind: 'voice' },
  ],
};
const adapter = (): ServersAdapter => ({
  list: vi.fn().mockResolvedValue([fixture]),
  open: vi.fn().mockResolvedValue(fixture),
  create: vi.fn().mockResolvedValue(fixture),
  createChannel: vi.fn().mockResolvedValue({
    id: 'channel-1',
    name: 'novedades',
    kind: 'text',
  }),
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
  it('matches the published channel-name boundaries', () => {
    for (const invalid of [
      '',
      '   ',
      'a'.repeat(101),
      'a\nb',
      'a\tb',
      'a\u0000b',
      'a\u00a0b',
    ])
      expect(validateChannelName(invalid)).toBeTruthy();
    for (const valid of [' novedades ', 'a'.repeat(100), '🎮'.repeat(100)])
      expect(validateChannelName(valid)).toBeUndefined();
  });
  it('creates once, opens both channels and clears data across logout', async () => {
    expect(await mockServersAdapter.list()).toEqual([]);
    const created = await mockServersAdapter.create(' Mi comunidad ');
    expect(created.name).toBe('Mi comunidad');
    expect(created.channels.map((channel) => channel.kind)).toEqual([
      'text',
      'voice',
    ]);
    expect(await mockServersAdapter.open(created.id)).toEqual(created);
    expect(await mockServersAdapter.list()).toHaveLength(1);
    clearActiveSession();
    setAuthenticatedUser({ displayName: 'Other', email: 'other@example.test' });
    expect(await mockServersAdapter.list()).toEqual([]);
    await expect(mockServersAdapter.open(created.id)).rejects.toThrow(
      'no está disponible',
    );
    await expect(mockServersAdapter.create('')).rejects.toThrow(
      'Ingresá un nombre',
    );
  });
  it('creates normalized channels and rejects invalid or duplicate names', async () => {
    const server = await mockServersAdapter.create('Comunidad');
    const channel = await mockServersAdapter.createChannel(server.id, {
      name: ' Novedades ',
      kind: 'text',
    });
    expect(channel).toMatchObject({ name: 'novedades', kind: 'text' });
    expect((await mockServersAdapter.open(server.id)).channels).toContainEqual(
      channel,
    );
    await expect(
      mockServersAdapter.createChannel(server.id, {
        name: 'NOVEDADES',
        kind: 'voice',
      }),
    ).rejects.toThrow('Ya existe');
    await expect(
      mockServersAdapter.createChannel(server.id, { name: '', kind: 'text' }),
    ).rejects.toThrow('Ingresá un nombre');
  });
  it('prevents pending writes from crossing a session boundary', async () => {
    const pending = mockServersAdapter.create('Too late');
    clearActiveSession();
    await expect(pending).rejects.toThrow('La sesión terminó');
    setAuthenticatedUser({ displayName: 'Demo', email: 'demo@example.test' });
    expect(await mockServersAdapter.list()).toEqual([]);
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
    let complete!: (items: readonly ServerDetail[]) => void;
    const service = adapter();
    vi.mocked(service.list).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const list = renderHook(() => useServerList(service));
    list.unmount();
    await act(async () => complete([fixture]));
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
  it('validates and submits channel creation once while retaining failed input', async () => {
    const service = adapter();
    const created = vi.fn();
    const form = renderHook(() =>
      useCreateChannel('server-1', created, service),
    );
    await act(async () => form.result.current.submit());
    expect(service.createChannel).not.toHaveBeenCalled();

    act(() => {
      form.result.current.setName('Novedades');
      form.result.current.setKind('voice');
    });
    vi.mocked(service.createChannel).mockRejectedValueOnce(
      new ServerError('Ya existe un canal con ese nombre.'),
    );
    await act(async () => form.result.current.submit());
    expect(form.result.current.name).toBe('Novedades');
    expect(form.result.current.kind).toBe('voice');
    expect(form.result.current.error).toContain('Ya existe');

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
      name: 'Novedades',
      kind: 'voice',
    });
    await act(async () => {
      complete({ id: 'voice-2', name: 'novedades', kind: 'voice' });
      await pending;
    });
    expect(created).toHaveBeenCalledExactlyOnceWith({
      id: 'voice-2',
      name: 'novedades',
      kind: 'voice',
    });
  });
});
