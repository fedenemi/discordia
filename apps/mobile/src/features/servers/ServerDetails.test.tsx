import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerError, type ServerDetail } from '@discordia/shared';
import { ChannelRoute, ServerDetails } from './ServerViews';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const adapter = vi.hoisted(() => ({
  open: vi.fn(),
  updateChannel: vi.fn(),
  deleteChannel: vi.fn(),
}));

vi.mock('../../core/mobileServersAdapter', () => ({ mobileServersAdapter: adapter }));
vi.mock('./InvitationsPanel', () => ({ InvitationsPanel: () => null }));
vi.mock('../voice/VoiceChannel', () => ({
  VoiceChannel: (props: Record<string, unknown>) => createElement('VoiceRoom', props),
}));
vi.mock('expo-router', () => ({ useFocusEffect: vi.fn() }));
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn() }));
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

const channel = { id: 'channel-1', name: 'general', kind: 'text' } as const;
const detail: ServerDetail = {
  id: 'server-1',
  name: 'Community',
  canDeleteChannels: true,
  channels: [channel],
};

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

async function render() {
  const view: Root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    view.render(<ServerDetails id="server-1" back={vi.fn()} openChannel={vi.fn()} />),
  );
  return view;
}

beforeEach(() => {
  adapter.open.mockReset().mockResolvedValue(detail);
  adapter.deleteChannel.mockReset().mockResolvedValue(undefined);
});

afterEach(() => vi.clearAllMocks());

describe('Mobile server details and channel navigation', () => {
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
    expect(findText(view.container, '# general')).toBeDefined();
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Pressable' &&
          node.props.accessibilityLabel === 'Eliminar canal de texto general',
      ),
    ).toHaveLength(0);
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
