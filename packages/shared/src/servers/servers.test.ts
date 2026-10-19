import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
} from '../auth/activeSession';
import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import { mockServersAdapter } from './mockServersAdapter';
import { createGatewayServersAdapter } from './gatewayServersAdapter';
import {
  useCreateChannel,
  useCreateCategory,
  useDeleteChannel,
  useCreateServer,
  useMoveChannel,
  useReorderNavigation,
  useServerDetail,
  useServerList,
  useUpdateChannel,
} from './hooks';
import {
  ServerError,
  type CreateServerInput,
  normalizeCategoryName,
  normalizeChannelInput,
  normalizeUpdateChannelInput,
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
  ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  orderVersion: '7',
  categories: [{ id: 'category-1', name: 'Equipo', position: 0 }],
  channels: [
    {
      id: 'text-1',
      name: 'general',
      kind: 'text',
      position: 0,
      version: 1,
    },
    {
      id: 'voice-1',
      name: 'reuniones',
      kind: 'voice',
      categoryId: 'category-1',
      position: 0,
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
  updateChannel: vi.fn().mockResolvedValue(fixture.channels[0]),
  moveChannel: vi.fn().mockResolvedValue(fixture.channels[0]),
  reorderNavigation: vi.fn().mockResolvedValue({
    resourceType: 'channel',
    resourceId: fixture.channels[0].id,
    categoryId: null,
    position: 0,
    orderVersion: '8',
  }),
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
    const created = await mockServersAdapter.create({
      name: ' Mi comunidad ',
      requestId: crypto.randomUUID(),
    });
    expect(created.name).toBe('Mi comunidad');
    const opened = await mockServersAdapter.open(created.id);
    expect(opened.channels.map((channel) => channel.kind)).toEqual([
      'text',
      'voice',
    ]);
    expect(opened.channels.map((channel) => channel.name)).toEqual([
      'general',
      'general-voice',
    ]);
    expect(created).toEqual({
      id: opened.id,
      name: opened.name,
      ownerMembershipId: opened.ownerMembershipId,
    });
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
    const updated = await mockServersAdapter.updateChannel(
      created.id,
      channel.id,
      {
        name: 'avisos',
        topic: 'Nuevos avisos',
        version: channel.version ?? 1,
      },
    );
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
    await expect(
      mockServersAdapter.create({ name: '', requestId: crypto.randomUUID() }),
    ).rejects.toThrow('Ingresá un nombre');
  });
  it('prevents pending writes from crossing a session boundary', async () => {
    const pending = mockServersAdapter.create({
      name: 'Too late',
      requestId: crypto.randomUUID(),
    });
    clearActiveSession();
    await expect(pending).rejects.toThrow('La sesión terminó');
    setAuthenticatedUser({ displayName: 'Demo', email: 'demo@example.test' });
    expect(await mockServersAdapter.list()).toEqual({
      servers: [],
      nextCursor: null,
    });
  });
  it('models category-scoped collisions and explicit moves in the fixture', async () => {
    const created = await mockServersAdapter.create({
      name: 'Comunidad',
      requestId: crypto.randomUUID(),
    });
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

  it('persists dense category and channel positions in the ordering fixture', async () => {
    const created = await mockServersAdapter.create({
      name: 'Comunidad ordenada',
      requestId: crypto.randomUUID(),
    });
    const equipo = await mockServersAdapter.createCategory(
      created.id,
      'Equipo',
    );
    const proyectos = await mockServersAdapter.createCategory(
      created.id,
      'Proyectos',
    );

    let navigation = await mockServersAdapter.open(created.id);
    expect(
      navigation.categories.map(({ name, position }) => [name, position]),
    ).toEqual([
      ['Equipo', 0],
      ['Proyectos', 1],
    ]);
    const categoryOrder = await mockServersAdapter.reorderNavigation(
      created.id,
      {
        resourceType: 'category',
        resourceId: proyectos.id,
        position: 0,
        orderVersion: navigation.orderVersion,
      },
    );
    expect(categoryOrder.orderVersion).not.toBe(navigation.orderVersion);
    navigation = await mockServersAdapter.open(created.id);
    expect(
      navigation.categories.map(({ name, position }) => [name, position]),
    ).toEqual([
      ['Proyectos', 0],
      ['Equipo', 1],
    ]);

    const voice = navigation.channels.find(
      (channel) => channel.name === 'general-voice',
    );
    expect(voice).toBeDefined();
    if (!voice) throw new Error('Expected the fixture voice channel');
    const channelOrder = await mockServersAdapter.reorderNavigation(
      created.id,
      {
        resourceType: 'channel',
        resourceId: voice.id,
        categoryId: equipo.id,
        position: 0,
        orderVersion: navigation.orderVersion,
      },
    );
    navigation = await mockServersAdapter.open(created.id);
    expect(
      navigation.channels
        .filter((channel) => channel.categoryId === equipo.id)
        .map(({ name, position }) => [name, position]),
    ).toEqual([['general-voice', 0]]);
    expect(
      navigation.channels.find((channel) => channel.id === voice.id)?.version,
    ).toBe(voice.version + 1);
    await expect(
      mockServersAdapter.reorderNavigation(created.id, {
        resourceType: 'channel',
        resourceId: voice.id,
        categoryId: equipo.id,
        position: 0,
        orderVersion: categoryOrder.orderVersion,
      }),
    ).rejects.toThrow('otro dispositivo');
    expect(channelOrder.orderVersion).toBe(navigation.orderVersion);
  });
});

describe('Shared server screen behavior', () => {
  const session: AuthenticatedSession = {
    accessToken: 'test-access-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:15:00Z',
    sessionExpiresAt: '2099-02-01T00:00:00Z',
    identity: {
      userId: '11111111-1111-4111-8111-111111111111',
      sessionId: '22222222-2222-4222-8222-222222222222',
      isStaff: false,
    },
  };

  function renewSession(update: 'token' | 'presentation') {
    if (update === 'token') {
      setActiveSession({ ...session, accessToken: 'renewed-access-token' });
    } else {
      setAuthenticatedUser({
        displayName: 'Renamed',
        email: 'demo@example.test',
      });
    }
  }

  it.each(['token', 'presentation'] as const)(
    'keeps a pending submission locked after a same-session %s update',
    async (update) => {
      setActiveSession(session);
      const service = adapter();
      const created = vi.fn();
      let complete!: (server: ServerDetail) => void;
      vi.mocked(service.create).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
      );
      const form = renderHook(() => useCreateServer(created, service));
      act(() => form.result.current.setName('Original'));
      let pending!: Promise<void>;
      act(() => {
        pending = form.result.current.submit();
      });
      try {
        expect(form.result.current.busy).toBe(true);
        const first = vi.mocked(service.create).mock.calls[0][0];
        act(() => renewSession(update));
        expect(form.result.current.busy).toBe(true);
        act(() => form.result.current.setName('Changed while pending'));
        await act(async () => form.result.current.submit());
        expect(form.result.current.name).toBe('Original');
        expect(service.create).toHaveBeenCalledTimes(1);
        expect(vi.mocked(service.create).mock.calls[0][0]).toEqual(first);
      } finally {
        await act(async () => {
          complete(fixture);
          await pending;
        });
      }
      expect(created).toHaveBeenCalledExactlyOnceWith(fixture);
    },
  );

  it.each(['token', 'presentation'] as const)(
    'retains an uncertain snapshot after a same-session %s update',
    async (update) => {
      setActiveSession(session);
      const service = adapter();
      vi.mocked(service.create).mockRejectedValueOnce(
        new TypeError('lost response'),
      );
      const form = renderHook(() => useCreateServer(vi.fn(), service));
      const icon = {
        kind: 'web' as const,
        data: new Blob(['original'], { type: 'image/png' }),
        fileName: 'original.png',
        mimeType: 'image/png',
        size: 8,
      };
      act(() => {
        form.result.current.setName('Original');
        form.result.current.setIcon(icon);
      });
      await act(async () => form.result.current.submit());
      const first = vi.mocked(service.create).mock.calls[0][0];
      expect(form.result.current.uncertain).toBe(true);
      act(() => renewSession(update));
      expect(form.result.current.uncertain).toBe(true);
      act(() => {
        form.result.current.setName('Changed after renewal');
        form.result.current.setIcon(undefined);
      });
      expect(form.result.current.name).toBe('Original');
      expect(form.result.current.icon).toBe(icon);
      await act(async () => form.result.current.submit());
      expect(service.create).toHaveBeenCalledTimes(2);
      expect(vi.mocked(service.create).mock.calls[1][0]).toEqual(first);
    },
  );

  it.each(['session', 'user'] as const)(
    'ignores the pending creation after a real %s boundary changes',
    async (boundary) => {
      setActiveSession(session);
      const service = adapter();
      const created = vi.fn();
      let complete!: (server: ServerDetail) => void;
      vi.mocked(service.create).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
      );
      const form = renderHook(() => useCreateServer(created, service));
      act(() => form.result.current.setName('Original'));
      let pending!: Promise<void>;
      act(() => {
        pending = form.result.current.submit();
      });
      try {
        expect(form.result.current.busy).toBe(true);
        act(() => {
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              sessionId:
                boundary === 'session'
                  ? '44444444-4444-4444-8444-444444444444'
                  : session.identity.sessionId,
              userId:
                boundary === 'user'
                  ? '33333333-3333-4333-8333-333333333333'
                  : session.identity.userId,
            },
          });
        });
        expect(form.result.current.busy).toBe(false);
      } finally {
        await act(async () => {
          complete(fixture);
          await pending;
        });
      }
      expect(created).not.toHaveBeenCalled();
      act(() => form.result.current.setName('Current session'));
      await act(async () => form.result.current.submit());
      expect(created).toHaveBeenCalledExactlyOnceWith(fixture);
      const requests = vi
        .mocked(service.create)
        .mock.calls.map(([input]) => input);
      expect(requests).toHaveLength(2);
      expect(requests[1].requestId).not.toBe(requests[0].requestId);
      expect(requests[1].name).toBe('Current session');
    },
  );

  it.each([502, 503])(
    'replays one committed creation after an indeterminate Gateway HTTP %s',
    async (status) => {
      const committed = new Map<
        string,
        {
          server: {
            id: string;
            name: string;
            icon_url: null;
            owner_membership_id: string;
          };
          channels: [];
        }
      >();
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockImplementation(async (_url, options) => {
          const input = JSON.parse(options?.body as string);
          const stored = committed.get(input.request_id);
          if (stored)
            return new Response(JSON.stringify(stored), { status: 200 });
          committed.set(input.request_id, {
            server: {
              id: 'server-1',
              name: input.name,
              icon_url: null,
              owner_membership_id: fixture.ownerMembershipId,
            },
            channels: [],
          });
          return new Response(
            JSON.stringify({ message: 'private-upstream-detail' }),
            { status, headers: { 'Content-Type': 'application/json' } },
          );
        });
      const service = createGatewayServersAdapter({
        apiBaseUrl: 'https://gateway.example.test',
        fetch,
        getAuthorization: () => ({
          accessToken: 'test-token',
          userId: 'user-1',
        }),
      });
      const created = vi.fn();
      const form = renderHook(() => useCreateServer(created, service));
      act(() => form.result.current.setName('Original'));
      await act(async () => form.result.current.submit());
      expect(created).not.toHaveBeenCalled();
      expect(form.result.current.uncertain).toBe(true);
      act(() => form.result.current.setName('A different creation'));
      await act(async () => form.result.current.submit());
      const requests = fetch.mock.calls.map(([, options]) =>
        JSON.parse(options?.body as string),
      );
      expect(requests).toHaveLength(2);
      expect(requests[1]).toEqual(requests[0]);
      expect(committed.size).toBe(1);
      expect(created).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: 'server-1', name: 'Original' }),
      );
    },
  );

  it.each([
    [502, 'Server icon upload failed'],
    [503, 'Server icon uploads are unavailable'],
  ] as const)(
    'allows correction after the confirmed Servers HTTP %s rejection',
    async (status, detail) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ detail }), { status }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              server: {
                id: 'server-1',
                name: 'Corrected',
                icon_url: null,
                owner_membership_id: fixture.ownerMembershipId,
              },
              channels: [],
            }),
            { status: 201 },
          ),
        );
      const service = createGatewayServersAdapter({
        apiBaseUrl: 'https://gateway.example.test',
        fetch,
        getAuthorization: () => ({
          accessToken: 'test-token',
          userId: 'user-1',
        }),
      });
      const created = vi.fn();
      const form = renderHook(() => useCreateServer(created, service));
      act(() => form.result.current.setName('Original'));
      await act(async () => form.result.current.submit());
      expect(form.result.current.uncertain).toBe(false);
      expect(created).not.toHaveBeenCalled();
      act(() => form.result.current.setName('Corrected'));
      await act(async () => form.result.current.submit());
      expect(JSON.parse(fetch.mock.calls[1][1]?.body as string).name).toBe(
        'Corrected',
      );
      expect(created).toHaveBeenCalledOnce();
    },
  );
  it('allows correction after a confirmed HTTP rejection without reusing the old snapshot', async () => {
    const wire = {
      server: {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Corrected',
        icon_url: null,
        owner_membership_id: fixture.ownerMembershipId,
      },
      channels: [],
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Invalid icon' }), {
          status: 422,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(wire), { status: 201 }),
      );
    const service = createGatewayServersAdapter({
      apiBaseUrl: 'https://gateway.example.test',
      fetch,
      getAuthorization: () => ({ accessToken: 'test-token', userId: 'user-1' }),
    });
    const created = vi.fn();
    const form = renderHook(() => useCreateServer(created, service));
    act(() => form.result.current.setName('Original'));
    await act(async () => form.result.current.submit());
    expect(created).not.toHaveBeenCalled();
    act(() => form.result.current.setName('Corrected'));
    await act(async () => form.result.current.submit());
    const sent = JSON.parse(fetch.mock.calls[1][1]?.body as string);
    expect(sent.name).toBe('Corrected');
    expect(created).toHaveBeenCalledOnce();
  });

  it('freezes the selected file as well as the name for an uncertain retry', async () => {
    const service = adapter();
    vi.mocked(service.create).mockRejectedValueOnce(
      new TypeError('lost response'),
    );
    const form = renderHook(() => useCreateServer(vi.fn(), service));
    const first = {
      kind: 'web' as const,
      data: new Blob(['original'], { type: 'image/png' }),
      fileName: 'original.png',
      mimeType: 'image/png',
      size: 8,
    };
    act(() => {
      form.result.current.setName('Original');
      form.result.current.setIcon(first);
    });
    await act(async () => form.result.current.submit());
    act(() =>
      form.result.current.setIcon({
        ...first,
        data: new Blob(['replacement']),
        fileName: 'replacement.png',
        size: 11,
      }),
    );
    await act(async () => form.result.current.submit());
    expect(vi.mocked(service.create).mock.calls[1][0]).toEqual(
      vi.mocked(service.create).mock.calls[0][0],
    );
    expect(vi.mocked(service.create).mock.calls[1][0].icon).toBe(first);
  });
  it('keeps a logical creation ID and its name snapshot after an uncertain result', async () => {
    const service = adapter();
    vi.mocked(service.create).mockRejectedValueOnce(
      new TypeError('lost response'),
    );
    const form = renderHook(() => useCreateServer(vi.fn(), service));
    act(() => form.result.current.setName('Original'));
    await act(async () => form.result.current.submit());
    const first = vi.mocked(service.create).mock.calls[0][0];
    expect(first).toMatchObject({
      name: 'Original',
      requestId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      ),
    });
    act(() => form.result.current.setName('Changed after uncertain result'));
    await act(async () => form.result.current.submit());
    expect(vi.mocked(service.create).mock.calls[1][0]).toEqual(first);
    expect(form.result.current.error).not.toContain('lost response');
  });

  it.each(['provider failure', 'unavailable storage'])(
    'keeps an uncertain creation frozen after a retry reports %s',
    async (rejection) => {
      setActiveSession(session);
      const service = adapter();
      const created = vi.fn();
      const communities = new Map<string, ServerDetail>();
      let firstOperation!: Promise<ServerDetail>;
      let completeFirst!: () => void;
      let firstFinished = false;

      function commit(input: CreateServerInput): ServerDetail {
        const replay = communities.get(input.requestId);
        if (replay) return replay;
        const server = {
          ...fixture,
          id: `server-${communities.size + 1}`,
          name: input.name,
        };
        communities.set(input.requestId, server);
        return server;
      }

      vi.mocked(service.create)
        .mockImplementation(async (input) => {
          await firstOperation;
          return commit(input);
        })
        .mockImplementationOnce((input) => {
          // The client loses the response while the accepted backend work continues.
          firstOperation = new Promise((resolve) => {
            completeFirst = () => {
              firstFinished = true;
              resolve(commit(input));
            };
          });
          return Promise.reject(new TypeError('lost response'));
        })
        .mockRejectedValueOnce(new ServerError(rejection, false));

      const form = renderHook(() => useCreateServer(created, service));
      const icon = {
        kind: 'web' as const,
        data: new Blob(['original'], { type: 'image/png' }),
        fileName: 'original.png',
        mimeType: 'image/png',
        size: 8,
      };
      act(() => {
        form.result.current.setName('Original');
        form.result.current.setIcon(icon);
      });
      await act(async () => form.result.current.submit());
      try {
        expect(form.result.current.uncertain).toBe(true);
        await act(async () => form.result.current.submit());
        expect(firstFinished).toBe(false);
        expect(communities.size).toBe(0);
        expect(created).not.toHaveBeenCalled();
        expect(form.result.current.uncertain).toBe(true);
        act(() => {
          form.result.current.setName('A different creation');
          form.result.current.setIcon(undefined);
        });
        expect(form.result.current.name).toBe('Original');
        expect(form.result.current.icon).toBe(icon);

        completeFirst();
        await firstOperation;
        await act(async () => form.result.current.submit());
        const requests = vi
          .mocked(service.create)
          .mock.calls.map(([input]) => input);
        expect(requests).toHaveLength(3);
        expect(requests[1]).toEqual(requests[0]);
        expect(requests[2]).toEqual(requests[0]);
        expect(communities.size).toBe(1);
        expect(created).toHaveBeenCalledExactlyOnceWith(
          communities.get(requests[0].requestId),
        );
        expect(form.result.current.uncertain).toBe(false);
        act(() => form.result.current.setName('After confirmed creation'));
        expect(form.result.current.name).toBe('After confirmed creation');
      } finally {
        completeFirst();
        await firstOperation;
      }
    },
  );

  it('ignores a successful creation from the previous session', async () => {
    setActiveSession(session);
    const service = adapter();
    const created = vi.fn();
    let complete!: (server: ServerDetail) => void;
    vi.mocked(service.create).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const form = renderHook(() => useCreateServer(created, service));
    act(() => form.result.current.setName('Old session'));
    let pending!: Promise<void>;
    act(() => {
      pending = form.result.current.submit();
    });
    act(() => {
      clearActiveSession();
      setActiveSession({
        ...session,
        identity: {
          ...session.identity,
          userId: '33333333-3333-4333-8333-333333333333',
          sessionId: '44444444-4444-4444-8444-444444444444',
        },
      });
      setAuthenticatedUser({
        displayName: 'Other',
        email: 'other@example.test',
      });
    });
    await act(async () => {
      complete(fixture);
      await pending;
    });
    expect(created).not.toHaveBeenCalled();
  });

  it.each([
    ['image/gif', 10],
    ['application/octet-stream', 10],
    ['', 10],
    ['image/png', 5 * 1024 * 1024 + 1],
  ])(
    'rejects an icon with MIME %s and size %s before creation',
    async (mimeType, size) => {
      const service = adapter();
      const form = renderHook(() => useCreateServer(vi.fn(), service));
      act(() => {
        form.result.current.setName('Community');
        form.result.current.setIcon({
          kind: 'web',
          data: new Blob(['fixture'], { type: mimeType }),
          fileName: 'icon',
          mimeType,
          size,
        });
      });
      await act(async () => form.result.current.submit());
      expect(service.create).not.toHaveBeenCalled();
      expect(form.result.current.iconError).toBeTruthy();
    },
  );

  it.each(['image/jpeg', 'image/png', 'image/webp'])(
    'accepts %s at the 5 MiB limit',
    async (mimeType) => {
      const service = adapter();
      const form = renderHook(() => useCreateServer(vi.fn(), service));
      const data = new Blob([new Uint8Array(5 * 1024 * 1024)], {
        type: mimeType,
      });
      const icon = {
        kind: 'web' as const,
        data,
        fileName: 'icon',
        mimeType,
        size: data.size,
      };
      act(() => {
        form.result.current.setName('Community');
        form.result.current.setIcon(icon);
      });
      await act(async () => form.result.current.submit());
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({ icon, name: 'Community' }),
      );
    },
  );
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
        position: fixture.channels[1].position,
        version: 4,
      });
      await pending;
    });
    expect(moved).toHaveBeenCalledOnce();
  });
  it('reorders with the observed server revision and reloads only after acknowledgment', async () => {
    const service = adapter();
    const committed = vi.fn();
    let complete!: (
      result: Awaited<ReturnType<ServersAdapter['reorderNavigation']>>,
    ) => void;
    vi.mocked(service.reorderNavigation).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const reorder = renderHook(() =>
      useReorderNavigation(fixture, committed, service),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = reorder.result.current.reorder({
        resourceType: 'channel',
        resourceId: 'voice-1',
        categoryId: null,
        position: 1,
      });
      void reorder.result.current.reorder({
        resourceType: 'channel',
        resourceId: 'voice-1',
        categoryId: null,
        position: 1,
      });
    });
    expect(service.reorderNavigation).toHaveBeenCalledExactlyOnceWith(
      'server-1',
      {
        resourceType: 'channel',
        resourceId: 'voice-1',
        categoryId: null,
        position: 1,
        orderVersion: '7',
      },
    );
    expect(committed).not.toHaveBeenCalled();
    await act(async () => {
      complete({
        resourceType: 'channel',
        resourceId: 'voice-1',
        categoryId: null,
        position: 1,
        orderVersion: '8',
      });
      await pending;
    });
    expect(committed).toHaveBeenCalledOnce();
    expect(reorder.result.current.busy).toBe(false);
  });
  it('keeps the current navigation when reordering is rejected', async () => {
    const service = adapter();
    const committed = vi.fn();
    vi.mocked(service.reorderNavigation).mockRejectedValueOnce(
      new ServerError('El orden cambió. Actualizá e intentá de nuevo.'),
    );
    const reorder = renderHook(() =>
      useReorderNavigation(fixture, committed, service),
    );
    await act(async () =>
      reorder.result.current.reorder({
        resourceType: 'category',
        resourceId: 'category-1',
        position: 0,
      }),
    );
    expect(committed).not.toHaveBeenCalled();
    expect(reorder.result.current.error).toContain('El orden cambió');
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
    const channel = {
      ...fixture.channels[0],
      topic: 'Original topic',
      version: 1,
    };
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
    expect(service.updateChannel).toHaveBeenLastCalledWith(
      'server-1',
      'text-1',
      {
        name: 'nuevo-general',
        topic: 'Nuevo topic',
        version: 1,
      },
    );
    const updatedChannel = {
      ...channel,
      name: 'nuevo-general',
      topic: 'Nuevo topic',
      version: 2,
    };
    await act(async () => {
      complete(updatedChannel);
      await pending;
    });
    expect(updated).toHaveBeenCalledExactlyOnceWith(updatedChannel);
  });
});
