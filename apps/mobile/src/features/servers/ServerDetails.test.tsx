import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerError, type ServerDetail } from '@discordia/shared';
import { ServerDetails } from './ServerViews';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const adapter = vi.hoisted(() => ({
  open: vi.fn(),
  createCategory: vi.fn(),
  moveChannel: vi.fn(),
  deleteChannel: vi.fn(),
}));

vi.mock('../../core/mobileServersAdapter', () => ({ mobileServersAdapter: adapter }));
vi.mock('./InvitationsPanel', () => ({ InvitationsPanel: () => null }));
vi.mock('expo-router', () => ({ useFocusEffect: vi.fn() }));
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn() }));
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
  adapter.createCategory.mockReset();
  adapter.moveChannel.mockReset();
  adapter.deleteChannel.mockReset().mockResolvedValue(undefined);
});

afterEach(() => vi.clearAllMocks());

describe('Mobile server categories and channel administration', () => {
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
});
