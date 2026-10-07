import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerError, type ServerDetail, type ServersAdapter } from '@discordia/shared';
import { ModerationPanel } from './ModerationPanel';
import { ChannelRoute, ServerDetails } from './ServerViews';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const adapter = vi.hoisted(() => ({
  open: vi.fn(),
  updateChannel: vi.fn(),
  createCategory: vi.fn(),
  moveChannel: vi.fn(),
  deleteChannel: vi.fn(),
  listModeratableMembers: vi.fn(),
  applyMemberMute: vi.fn(),
  revokeMemberMute: vi.fn(),
}));

vi.mock('../../core/mobileServersAdapter', () => ({ mobileServersAdapter: adapter }));
vi.mock('./InvitationsPanel', () => ({ InvitationsPanel: () => null }));
vi.mock('../voice/VoiceChannel', () => ({
  VoiceChannel: (props: Record<string, unknown>) => createElement('VoiceRoom', props),
}));
vi.mock('expo-router', () => ({ useFocusEffect: vi.fn() }));
vi.mock('expo-crypto', () => ({
  randomUUID: vi.fn(() => '40000000-0000-4000-8000-000000000001'),
}));
vi.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
}));
vi.mock('react-native', () => {
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Image: host('Image'),
    FlatList: host('FlatList'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: host('Modal'),
    Platform: { OS: 'android' },
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

const channel = {
  id: 'channel-1',
  name: 'general',
  kind: 'text',
  version: 1,
} as const;
const detail: ServerDetail = {
  id: 'server-1',
  name: 'Community',
  canDeleteChannels: true,
  categories: [],
  channels: [channel],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => {
    resolve = complete;
  });
  return { promise, resolve };
}

function findText(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}

function button(root: TestInstance, title: string) {
  const target = root
    .queryAll(node => node.type === 'Pressable')
    .find(node => node.props.accessibilityLabel === title || findText(node, title));
  if (!target) throw new Error(`Button not found: ${title}`);
  return target;
}

async function press(root: TestInstance, title: string) {
  await act(async () => {
    const target = button(root, title);
    if (target.props.disabled) throw new Error(`Button is disabled: ${title}`);
    target.props.onPress();
    await Promise.resolve();
  });
}

async function enterName(root: TestInstance, name: string) {
  await act(async () => {
    const input = root
      .queryAll(node => node.type === 'TextInput')
      .find(
        node =>
          node.props.accessibilityLabel ===
          'Nombre del canal para confirmar la eliminación',
      );
    if (!input) throw new Error('Confirmation field not found');
    input.props.onChangeText(name);
  });
}

async function enterEditField(root: TestInstance, label: string, value: string) {
  await act(async () => {
    const input = root
      .queryAll(node => node.type === 'TextInput')
      .find(node => node.props.accessibilityLabel === label);
    if (!input) throw new Error(`Field not found: ${label}`);
    input.props.onChangeText(value);
  });
}

async function enterCategoryName(root: TestInstance, name: string) {
  await act(async () => {
    const input = root
      .queryAll(node => node.type === 'TextInput')
      .find(node => node.props.accessibilityLabel === 'Nombre de la categoría');
    if (!input) throw new Error('Category field not found');
    input.props.onChangeText(name);
  });
}

async function render() {
  const view: Root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    view.render(<ServerDetails id="server-1" back={vi.fn()} openChannel={vi.fn()} />),
  );
  return view;
}

beforeEach(() => {
  adapter.open.mockReset().mockResolvedValue(detail);
  adapter.updateChannel.mockReset();
  adapter.createCategory.mockReset();
  adapter.moveChannel.mockReset();
  adapter.deleteChannel.mockReset().mockResolvedValue(undefined);
  adapter.listModeratableMembers.mockReset().mockResolvedValue({
    members: [],
    nextCursor: null,
  });
  adapter.applyMemberMute.mockReset();
  adapter.revokeMemberMute.mockReset().mockResolvedValue(undefined);
});

afterEach(() => vi.clearAllMocks());

describe('Mobile server details, categories, and channel administration', () => {
  it('renders the stored server icon and falls back to initials on failure', async () => {
    const uri = 'https://images.example.test/server.png';
    adapter.open.mockResolvedValue({ ...detail, iconUrl: uri });
    const view = await render();
    const images = view.container.queryAll(node => node.type === 'Image');
    expect(images).toHaveLength(1);
    expect(images[0].props.source).toEqual({ uri });
    await act(async () => images[0].props.onError());
    expect(findText(view.container, 'CO')).toBeDefined();
    await act(async () => view.unmount());
  });

  it('opens voice navigation and supplies the selected room to the native screen', async () => {
    adapter.open.mockResolvedValue({
      ...detail,
      channels: [{ id: 'voice-1', name: 'Sala', kind: 'voice' }],
    });
    const openChannel = vi.fn();
    const view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () =>
      view.render(
        <ServerDetails id="server-1" back={vi.fn()} openChannel={openChannel} />,
      ),
    );
    await press(view.container, 'Abrir canal Sala');
    expect(openChannel).toHaveBeenCalledWith('voice-1');
    await act(async () =>
      view.render(
        <ChannelRoute
          serverId="server-1"
          channelId="voice-1"
          messagesAdapter={{ connect: vi.fn() }}
          back={vi.fn()}
        />,
      ),
    );
    const voice = view.container.queryAll(node => node.type === 'VoiceRoom')[0];
    expect(voice.props).toMatchObject({
      serverId: 'server-1',
      channelId: 'voice-1',
      channelName: 'Sala',
    });
    await act(async () => view.unmount());
  });
  it('hides deletion without the current Servers capability', async () => {
    adapter.open.mockResolvedValue({ ...detail, canDeleteChannels: false });
    const view = await render();
    expect(findText(view.container, 'General')).toBeDefined();
    expect(findText(view.container, '# general')).toBeDefined();
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Pressable' &&
          node.props.accessibilityLabel === 'Eliminar canal de texto general',
      ),
    ).toHaveLength(0);
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Pressable' &&
          (node.props.accessibilityLabel === 'Crear categoría' ||
            node.props.accessibilityLabel === 'Mover canal de texto general'),
      ),
    ).toHaveLength(0);
    await act(async () => view.unmount());
  });

  it('renders General first and preserves category and channel order from Servers', async () => {
    adapter.open.mockResolvedValue({
      ...detail,
      categories: [
        { id: 'category-2', name: 'Proyectos' },
        { id: 'category-1', name: 'Equipo' },
      ],
      channels: [
        { ...channel, id: 'general-1', name: 'Sala general' },
        {
          ...channel,
          id: 'project-2',
          name: 'Entrega',
          categoryId: 'category-2',
        },
        {
          ...channel,
          id: 'project-1',
          name: 'Diseño',
          kind: 'voice',
          categoryId: 'category-2',
        },
        {
          ...channel,
          id: 'team-1',
          name: 'Coordinación',
          categoryId: 'category-1',
        },
      ],
    });
    const view = await render();
    const labels = view.container
      .queryAll(node => node.type === 'Text')
      .map(node => node.children.join(''));
    const orderedLabels = [
      'General',
      '# Sala general',
      'Proyectos',
      '# Entrega',
      '◖◗ Diseño',
      'Equipo',
      '# Coordinación',
    ];
    for (const label of orderedLabels) expect(labels).toContain(label);
    for (let index = 1; index < orderedLabels.length; index += 1) {
      expect(labels.indexOf(orderedLabels[index - 1])).toBeLessThan(
        labels.indexOf(orderedLabels[index]),
      );
    }
    await act(async () => view.unmount());
  });

  it('creates a category and reloads navigation from Servers', async () => {
    let current = detail;
    adapter.open.mockImplementation(async () => current);
    adapter.createCategory.mockImplementation(async (_serverId, name) => {
      const category = { id: 'category-1', name: name.trim() };
      current = { ...current, categories: [category] };
      return category;
    });
    const view = await render();
    await press(view.container, 'Crear categoría');
    await enterCategoryName(view.container, 'Equipo Creativo');
    await press(view.container, 'Confirmar creación de categoría');
    expect(adapter.createCategory).toHaveBeenCalledExactlyOnceWith(
      detail.id,
      'Equipo Creativo',
    );
    expect(adapter.open).toHaveBeenCalledTimes(2);
    expect(findText(view.container, 'Equipo Creativo')).toBeDefined();
    expect(findText(view.container, 'Categoría Equipo Creativo creada.')).toBeDefined();
    await act(async () => view.unmount());
  });

  it('moves a channel to a category and back to General with refreshed versions', async () => {
    const category = { id: 'category-1', name: 'Equipo' };
    let current: ServerDetail = {
      ...detail,
      categories: [category],
    };
    adapter.open.mockImplementation(async () => current);
    adapter.moveChannel.mockImplementation(
      async (_serverId, channelId, categoryId, version) => {
        const previous = current.channels.find(item => item.id === channelId)!;
        const moved = {
          id: previous.id,
          name: previous.name,
          kind: previous.kind,
          ...(previous.topic ? { topic: previous.topic } : {}),
          ...(categoryId ? { categoryId } : {}),
          version: version + 1,
        };
        current = { ...current, channels: [moved] };
        return moved;
      },
    );
    const view = await render();
    await press(view.container, 'Mover canal de texto general');
    await press(view.container, 'Mover a Equipo');
    expect(adapter.moveChannel).toHaveBeenLastCalledWith(
      detail.id,
      channel.id,
      category.id,
      1,
    );
    expect(adapter.open).toHaveBeenCalledTimes(2);
    expect(
      findText(findText(view.container, category.name)!.parent!, '# general'),
    ).toBeDefined();

    await press(view.container, 'Mover canal de texto general');
    await press(view.container, 'Mover a General');
    expect(adapter.moveChannel).toHaveBeenLastCalledWith(detail.id, channel.id, null, 2);
    expect(adapter.open).toHaveBeenCalledTimes(3);
    expect(
      findText(findText(view.container, 'General')!.parent!, '# general'),
    ).toBeDefined();
    await act(async () => view.unmount());
  });

  it('hides moderation and does not load members without the current capability', async () => {
    adapter.open.mockResolvedValue({ ...detail, canModerateMembers: false });
    const view = await render();
    expect(findText(view.container, 'Moderación')).toBeUndefined();
    expect(adapter.listModeratableMembers).not.toHaveBeenCalled();
    await act(async () => view.unmount());
  });

  it('shows member loading, error, manual refresh, and recovery states', async () => {
    const pending = deferred<{
      members: { membershipId: string; displayName: string; currentMute: null }[];
      nextCursor: null;
    }>();
    adapter.open.mockResolvedValue({ ...detail, canModerateMembers: true });
    adapter.listModeratableMembers
      .mockReset()
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new Error('private upstream details'))
      .mockResolvedValueOnce({
        members: [{ membershipId: 'member-1', displayName: 'Ana', currentMute: null }],
        nextCursor: null,
      });

    const view = await render();
    expect(findText(view.container, 'Cargando miembros…')).toBeDefined();
    await act(async () => {
      pending.resolve({ members: [], nextCursor: null });
      await Promise.resolve();
    });
    await press(view.container, 'Actualizar miembros');
    expect(findText(view.container, 'No pudimos cargar los miembros.')).toBeDefined();
    expect(findText(view.container, 'private upstream details')).toBeUndefined();
    await press(view.container, 'Reintentar miembros');
    expect(findText(view.container, 'Ana')).toBeDefined();
    expect(adapter.listModeratableMembers).toHaveBeenCalledTimes(3);
    await act(async () => view.unmount());
  });

  it('applies and revokes a temporary mute with accessible native controls', async () => {
    const membershipId = 'member-1';
    const muteId = 'mute-1';
    adapter.open.mockResolvedValue({ ...detail, canModerateMembers: true });
    adapter.listModeratableMembers.mockResolvedValue({
      members: [{ membershipId, displayName: 'Ana', currentMute: null }],
      nextCursor: null,
    });
    adapter.applyMemberMute.mockResolvedValue({
      id: muteId,
      membershipId,
      expiresAt: '2026-10-06T13:00:00Z',
    });
    const view = await render();
    expect(findText(view.container, 'Moderación')).toBeDefined();
    expect(findText(view.container, 'Ana')).toBeDefined();
    expect(findText(view.container, membershipId)).toBeUndefined();

    await enterEditField(view.container, 'Duración del mute en minutos', '0');
    await press(view.container, 'Aplicar mute');
    expect(adapter.applyMemberMute).not.toHaveBeenCalled();
    expect(
      findText(view.container, 'Ingresá una duración mayor que cero.'),
    ).toBeDefined();

    await enterEditField(view.container, 'Duración del mute en minutos', '30');
    await press(view.container, 'Aplicar mute');
    expect(adapter.applyMemberMute).toHaveBeenCalledOnce();
    expect(adapter.applyMemberMute.mock.calls[0][0]).toBe('server-1');
    expect(adapter.applyMemberMute.mock.calls[0][1]).toBe(membershipId);
    expect(adapter.applyMemberMute.mock.calls[0][2].requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(
      findText(
        view.container,
        `Mute vigente hasta ${new Date('2026-10-06T13:00:00Z').toLocaleString('es-AR')}`,
      ),
    ).toBeDefined();

    await press(view.container, 'Levantar mute de Ana');
    expect(adapter.revokeMemberMute).toHaveBeenCalledExactlyOnceWith(
      'server-1',
      membershipId,
      muteId,
    );
    await act(async () => view.unmount());
  });

  it('loads another member page and mutes the explicitly selected native member', async () => {
    const firstMembershipId = 'member-1';
    const secondMembershipId = 'member-2';
    adapter.listModeratableMembers
      .mockResolvedValueOnce({
        members: [
          {
            membershipId: firstMembershipId,
            displayName: 'Ana',
            currentMute: null,
          },
        ],
        nextCursor: 'page-2',
      })
      .mockResolvedValueOnce({
        members: [
          {
            membershipId: secondMembershipId,
            displayName: 'Bea',
            currentMute: null,
          },
        ],
        nextCursor: null,
      });
    adapter.applyMemberMute.mockResolvedValue({
      id: 'mute-2',
      membershipId: secondMembershipId,
      expiresAt: '2026-10-06T14:00:00Z',
    });
    const view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () =>
      view.render(
        <ModerationPanel
          serverId="server-1"
          adapter={adapter as unknown as ServersAdapter}
        />,
      ),
    );

    await press(view.container, 'Cargar más miembros');
    expect(adapter.listModeratableMembers).toHaveBeenNthCalledWith(
      2,
      'server-1',
      'page-2',
    );
    await press(view.container, 'Seleccionar a Bea');
    expect(findText(view.container, 'Miembro seleccionado: Bea')).toBeDefined();
    await press(view.container, 'Aplicar mute');

    expect(adapter.applyMemberMute).toHaveBeenCalledExactlyOnceWith(
      'server-1',
      secondMembershipId,
      expect.objectContaining({
        requestId: '40000000-0000-4000-8000-000000000001',
      }),
    );
    expect(
      findText(
        view.container,
        `Mute vigente hasta ${new Date('2026-10-06T14:00:00Z').toLocaleString('es-AR')}`,
      ),
    ).toBeDefined();
    await act(async () => view.unmount());
  });

  it('refreshes native members after a deterministic mute error', async () => {
    adapter.listModeratableMembers
      .mockResolvedValueOnce({
        members: [{ membershipId: 'member-1', displayName: 'Ana', currentMute: null }],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        members: [{ membershipId: 'member-2', displayName: 'Bea', currentMute: null }],
        nextCursor: null,
      });
    adapter.applyMemberMute.mockRejectedValueOnce(
      new ServerError('El mute cambió. Actualizá los miembros.'),
    );
    const view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () =>
      view.render(
        <ModerationPanel
          serverId="server-1"
          adapter={adapter as unknown as ServersAdapter}
        />,
      ),
    );

    await press(view.container, 'Aplicar mute');

    expect(
      findText(view.container, 'El mute cambió. Actualizá los miembros.'),
    ).toBeDefined();
    expect(findText(view.container, 'Bea')).toBeDefined();
    expect(adapter.listModeratableMembers).toHaveBeenCalledTimes(2);
    expect(() => button(view.container, 'Reintentar mute')).toThrow(
      'Button not found: Reintentar mute',
    );
    await act(async () => view.unmount());
  });

  it('retries an uncertain native mute with the same request identity', async () => {
    adapter.listModeratableMembers.mockResolvedValue({
      members: [{ membershipId: 'member-1', displayName: 'Ana', currentMute: null }],
      nextCursor: null,
    });
    adapter.applyMemberMute
      .mockRejectedValueOnce(new ServerError('No pudimos confirmar el resultado.', true))
      .mockResolvedValueOnce({
        id: 'mute-1',
        membershipId: 'member-1',
        expiresAt: '2026-10-06T14:00:00Z',
      });
    const view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () =>
      view.render(
        <ModerationPanel
          serverId="server-1"
          adapter={adapter as unknown as ServersAdapter}
        />,
      ),
    );

    await press(view.container, 'Aplicar mute');
    await press(view.container, 'Reintentar mute');

    expect(adapter.applyMemberMute).toHaveBeenCalledTimes(2);
    expect(adapter.applyMemberMute.mock.calls[1][2]).toEqual(
      adapter.applyMemberMute.mock.calls[0][2],
    );
    await act(async () => view.unmount());
  });

  it('requires the exact name, then removes the channel after one acknowledged request', async () => {
    let finish!: () => void;
    adapter.deleteChannel.mockImplementation(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        }),
    );
    const view = await render();
    await press(view.container, 'Eliminar canal de texto general');
    expect(view.container.queryAll(node => node.type === 'Modal')).toHaveLength(1);
    await press(view.container, 'Eliminar canal');
    expect(adapter.deleteChannel).not.toHaveBeenCalled();
    expect(
      findText(view.container, 'Escribí el nombre exacto del canal para confirmar.'),
    ).toBeDefined();
    await enterName(view.container, 'general');
    await press(view.container, 'Eliminar canal');
    expect(adapter.deleteChannel).toHaveBeenCalledExactlyOnceWith(
      detail.id,
      channel.id,
      channel.name,
    );
    expect(button(view.container, 'Eliminando canal…').props.disabled).toBe(true);
    await act(async () => finish());
    expect(findText(view.container, '# general')).toBeUndefined();
    expect(
      findText(view.container, 'Canal general retirado. Su historial se está borrando.'),
    ).toBeDefined();
    expect(findText(view.container, 'Community')).toBeDefined();
    expect(adapter.open).toHaveBeenCalledTimes(2);
    await act(async () => view.unmount());
  });

  it('keeps the channel after cancellation or a rejected request', async () => {
    adapter.deleteChannel.mockRejectedValue(
      new ServerError('Ya no tenés permiso para eliminar canales acá.'),
    );
    const view = await render();
    await press(view.container, 'Eliminar canal de texto general');
    await press(view.container, 'Cancelar');
    expect(adapter.deleteChannel).not.toHaveBeenCalled();
    await press(view.container, 'Eliminar canal de texto general');
    await enterName(view.container, 'general');
    await press(view.container, 'Eliminar canal');
    expect(
      findText(view.container, 'Ya no tenés permiso para eliminar canales acá.'),
    ).toBeDefined();
    expect(findText(view.container, '# general')).toBeDefined();
    await act(async () => view.unmount());
  });

  it('refreshes an uncertain result without repeating DELETE', async () => {
    adapter.deleteChannel.mockRejectedValue(
      new ServerError(
        'La solicitud tardó demasiado. Actualizá los canales antes de intentar de nuevo.',
      ),
    );
    const view = await render();
    await press(view.container, 'Eliminar canal de texto general');
    await enterName(view.container, 'general');
    await press(view.container, 'Eliminar canal');
    adapter.open.mockResolvedValue({ ...detail, channels: [] });
    await press(view.container, 'Actualizar canales');
    expect(adapter.deleteChannel).toHaveBeenCalledTimes(1);
    expect(findText(view.container, '# general')).toBeUndefined();
    expect(view.container.queryAll(node => node.type === 'Modal')).toHaveLength(0);
    await act(async () => view.unmount());
  });

  it('closes a pending confirmation when fresh navigation removes permission', async () => {
    const view = await render();
    await press(view.container, 'Eliminar canal de texto general');
    adapter.open.mockResolvedValue({ ...detail, canDeleteChannels: false });
    await press(view.container, 'Actualizar canales');
    expect(view.container.queryAll(node => node.type === 'Modal')).toHaveLength(0);
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Pressable' &&
          node.props.accessibilityLabel === 'Eliminar canal de texto general',
      ),
    ).toHaveLength(0);
    expect(adapter.deleteChannel).not.toHaveBeenCalled();
    await act(async () => view.unmount());
  });

  it('edits a channel and refreshes server details', async () => {
    const view = await render();
    await press(view.container, 'Editar canal de texto general');
    expect(findText(view.container, 'Editar general')).toBeDefined();
    await press(view.container, 'Cancelar');
    expect(findText(view.container, 'Editar general')).toBeUndefined();
    expect(adapter.updateChannel).not.toHaveBeenCalled();

    await press(view.container, 'Editar canal de texto general');
    await enterEditField(view.container, 'Nombre del canal', 'anuncios');
    await enterEditField(view.container, 'Tema del canal', 'Nuevos avisos');
    const updatedChannel = {
      ...channel,
      name: 'anuncios',
      topic: 'Nuevos avisos',
      version: 2,
    };
    adapter.updateChannel.mockResolvedValue(updatedChannel);
    adapter.open.mockResolvedValue({ ...detail, channels: [updatedChannel] });
    await press(view.container, 'Guardar cambios');
    expect(adapter.updateChannel).toHaveBeenCalledWith('server-1', 'channel-1', {
      name: 'anuncios',
      topic: 'Nuevos avisos',
      version: 1,
    });
    expect(findText(view.container, 'Canal anuncios actualizado.')).toBeDefined();
    await act(async () => view.unmount());
  });
});
