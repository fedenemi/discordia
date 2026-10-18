import { act, createElement, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
  type RolesAdapter,
} from '@discordia/shared';
import { CreateServer, ServerList } from './ServerViews';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  permission: vi.fn(),
  pick: vi.fn(),
  uuid: vi.fn(() => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
}));
vi.mock('../../core/mobileServersAdapter', () => ({ mobileServersAdapter: mocks }));
const rolesAdapter = vi.hoisted(() => ({
  list: vi.fn<RolesAdapter['list']>(),
  create: vi.fn<RolesAdapter['create']>(),
  selectDefault: vi.fn<RolesAdapter['selectDefault']>(),
  replacePermissions: vi.fn<RolesAdapter['replacePermissions']>(),
  listMembers: vi.fn(),
}));
const roleMemberNamesReader = vi.hoisted(() => vi.fn(async () => new Map()));
vi.mock('../../core/mobileRolesAdapter', () => ({
  mobileRolesAdapter: rolesAdapter,
  mobileRoleMemberNamesReader: roleMemberNamesReader,
}));
vi.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: mocks.permission,
  launchImageLibraryAsync: mocks.pick,
}));
vi.mock('expo-crypto', () => ({ randomUUID: mocks.uuid }));
vi.mock('expo-router', () => ({ useFocusEffect: vi.fn() }));
vi.mock('../voice/VoiceChannel', () => ({ VoiceChannel: () => null }));
vi.mock('./InvitationsPanel', () => ({ InvitationsPanel: () => null }));
vi.mock('../../components/ui/KeyboardAwareScrollView', () => ({
  KeyboardAwareScrollView: ({ children }: PropsWithChildren) =>
    createElement('ScrollView', {}, children),
}));
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  return {
    ...nativePresentation,
    ActivityIndicator: host('ActivityIndicator'),
    Image: host('Image'),
    Pressable: host('Pressable'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    ScrollView: host('ScrollView'),
    Modal: host('Modal'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Platform: { OS: 'android' },
    FlatList: ({
      data,
      renderItem,
    }: {
      data: unknown[];
      renderItem: (item: { item: unknown }) => ReactNode;
    }) => createElement('FlatList', {}, ...data.map(item => renderItem({ item }))),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

const detail = { id: 'server-1', name: 'La Taberna' };
const asset = {
  uri: 'file:///icon.png',
  fileName: 'icon.png',
  mimeType: 'image/png',
  fileSize: 16,
};
let view: Root;
beforeEach(() => {
  vi.resetAllMocks();
  clearActiveSession();
  setAuthenticatedUser({ displayName: 'Demo', email: 'demo@example.test' });
  mocks.uuid.mockReturnValue('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  mocks.permission.mockResolvedValue({ granted: true });
  mocks.pick.mockResolvedValue({ canceled: false, assets: [asset] });
  mocks.create.mockResolvedValue(detail);
  mocks.list.mockResolvedValue({ servers: [], nextCursor: null });
});
afterEach(async () => {
  if (view) await act(async () => view.unmount());
  clearActiveSession();
  vi.unstubAllGlobals();
});
function text(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}
async function press(title: string) {
  const button = view.container
    .queryAll(node => node.type === 'Pressable')
    .find(
      node =>
        node.props.accessibilityLabel ===
          (title === 'Elegir imagen' ? 'Elegir imagen del servidor' : title) ||
        text(node, title),
    );
  if (!button) throw new Error(`Missing button: ${title}`);
  await act(async () => button.props.onPress());
}
async function show() {
  view = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => view.render(<CreateServer cancel={vi.fn()} created={vi.fn()} />));
  await act(async () => {
    view.container
      .queryAll(
        node =>
          node.type === 'TextInput' &&
          node.props.accessibilityLabel === 'Nombre del servidor',
      )[0]
      .props.onChangeText('La Taberna');
  });
}
const previews = () => view.container.queryAll(node => node.type === 'Image');

describe('Android optional server icon (DIS-265)', () => {
  it('keeps one pending chooser and blocks creation until selection settles', async () => {
    let grant!: (permission: { granted: boolean }) => void;
    mocks.permission.mockReturnValueOnce(
      new Promise(resolve => {
        grant = resolve;
      }),
    );
    await show();
    await press('Elegir imagen');
    await press('Elegir imagen');
    expect(mocks.permission).toHaveBeenCalledOnce();
    const create = view.container
      .queryAll(node => node.type === 'Pressable')
      .find(node => text(node, 'Crear servidor'));
    expect(create?.props.disabled).toBe(true);
    expect(mocks.create).not.toHaveBeenCalled();
    await act(async () => grant({ granted: true }));
    expect(previews()[0].props.source).toEqual({ uri: asset.uri });
    expect(
      view.container
        .queryAll(node => node.type === 'Pressable')
        .find(node => text(node, 'Crear servidor'))?.props.disabled,
    ).toBe(false);
  });

  it('discards a late selection after recreation without replacing the new form icon', async () => {
    let resolveOld!: (result: unknown) => void;
    mocks.pick.mockReturnValueOnce(
      new Promise(resolve => {
        resolveOld = resolve;
      }),
    );
    await show();
    await press('Elegir imagen');
    await act(async () => view.unmount());
    await show();
    await press('Elegir imagen');
    await act(async () =>
      resolveOld({
        canceled: false,
        assets: [
          {
            ...asset,
            uri: 'file:///retired.webp',
            mimeType: 'image/webp',
          },
        ],
      }),
    );
    expect(previews()[0].props.source).toEqual({ uri: asset.uri });
    await press('Crear servidor');
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.create.mock.calls[0][0].icon.uri).toBe(asset.uri);
  });

  it('ignores a retired invalid selection and keeps iconless creation usable', async () => {
    let resolveOld!: (result: unknown) => void;
    mocks.pick.mockReturnValueOnce(
      new Promise(resolve => {
        resolveOld = resolve;
      }),
    );
    await show();
    await press('Elegir imagen');
    await act(async () => view.unmount());
    await show();
    await act(async () =>
      resolveOld({
        canceled: false,
        assets: [
          {
            ...asset,
            mimeType: 'image/gif',
          },
        ],
      }),
    );
    expect(previews()).toHaveLength(0);
    expect(
      view.container.queryAll(
        node => node.type === 'Text' && node.props.accessibilityRole === 'alert',
      ),
    ).toHaveLength(0);
    await press('Crear servidor');
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.create.mock.calls[0][0].icon).toBeUndefined();
  });

  it('keeps native launch errors safe and allows an explicit fresh attempt', async () => {
    mocks.pick.mockRejectedValueOnce(new Error('private native launcher details'));
    await show();
    await press('Elegir imagen');
    expect(
      text(view.container, 'No pudimos preparar la imagen seleccionada.'),
    ).toBeDefined();
    expect(text(view.container, 'private native launcher details')).toBeUndefined();
    expect(mocks.pick).toHaveBeenCalledOnce();
    await press('Elegir imagen');
    expect(previews()[0].props.source).toEqual({ uri: asset.uri });
  });

  it.each(['image/jpeg', 'image/webp'])(
    'preserves original %s selection metadata',
    async mimeType => {
      mocks.pick.mockResolvedValueOnce({
        canceled: false,
        assets: [{ ...asset, mimeType }],
      });
      await show();
      await press('Elegir imagen');
      await press('Crear servidor');
      expect(mocks.create.mock.calls[0][0].icon).toMatchObject({
        uri: asset.uri,
        mimeType,
        size: asset.fileSize,
      });
    },
  );

  it('asks permission only on explicit selection and submits the original native URI', async () => {
    await show();
    expect(mocks.permission).not.toHaveBeenCalled();
    await press('Elegir imagen');
    expect(mocks.permission).toHaveBeenCalledOnce();
    expect(mocks.pick).toHaveBeenCalledWith({
      mediaTypes: ['images'],
      allowsEditing: false,
      quality: 1,
    });
    expect(previews()[0].props.source).toEqual({ uri: asset.uri });
    await press('Crear servidor');
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'La Taberna',
        requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        icon: expect.objectContaining({
          uri: asset.uri,
          mimeType: asset.mimeType,
          size: asset.fileSize,
        }),
      }),
    );
    expect(mocks.uuid).toHaveBeenCalledOnce();
  });

  it('keeps creation without an icon available when permission is denied', async () => {
    mocks.permission.mockResolvedValue({ granted: false });
    await show();
    await press('Elegir imagen');
    expect(mocks.pick).not.toHaveBeenCalled();
    expect(
      view.container
        .queryAll(node => node.type === 'Text')
        .some(node => /permiso/i.test(node.children.join(''))),
    ).toBe(true);
    await press('Crear servidor');
    expect(mocks.create.mock.calls[0][0].icon).toBeUndefined();
  });

  it('keeps the previous selection when cancelled and removes it explicitly', async () => {
    await show();
    await press('Elegir imagen');
    mocks.pick.mockResolvedValueOnce({ canceled: true, assets: null });
    await press('Elegir imagen');
    expect(previews()[0].props.source).toEqual({ uri: asset.uri });
    await press('Quitar imagen');
    expect(previews()).toHaveLength(0);
    expect(text(view.container, 'LA')).toBeDefined();
    await press('Crear servidor');
    expect(mocks.create.mock.calls[0][0].icon).toBeUndefined();
  });

  it('allows an iconless creation when the first selection is cancelled', async () => {
    mocks.pick.mockResolvedValueOnce({ canceled: true, assets: null });
    await show();
    await press('Elegir imagen');
    expect(previews()).toHaveLength(0);
    await press('Crear servidor');
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.create.mock.calls[0][0].icon).toBeUndefined();
  });

  it.each([
    ['image/gif', 16],
    ['image/svg+xml', 16],
    ['image/png', 5 * 1024 * 1024 + 1],
  ])(
    'blocks creation after rejecting MIME %s and size %s until a valid selection',
    async (mimeType, fileSize) => {
      mocks.pick.mockResolvedValueOnce({
        canceled: false,
        assets: [{ ...asset, mimeType, fileSize }],
      });
      await show();
      await press('Elegir imagen');
      expect(previews()).toHaveLength(0);
      expect(
        view.container.queryAll(
          node => node.type === 'Text' && node.props.accessibilityRole === 'alert',
        ),
      ).not.toHaveLength(0);
      await press('Crear servidor');
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.uuid).not.toHaveBeenCalled();

      await press('Elegir imagen');
      expect(previews()[0].props.source).toEqual({ uri: asset.uri });
      await press('Crear servidor');
      expect(mocks.create).toHaveBeenCalledOnce();
      expect(mocks.create.mock.calls[0][0].icon).toMatchObject({
        uri: asset.uri,
        mimeType: asset.mimeType,
        size: asset.fileSize,
      });
    },
  );

  it('allows creation without an icon after explicitly removing a rejected selection', async () => {
    await show();
    await press('Elegir imagen');
    mocks.pick.mockResolvedValueOnce({
      canceled: false,
      assets: [{ ...asset, mimeType: 'image/gif' }],
    });
    await press('Elegir imagen');
    await press('Crear servidor');
    expect(mocks.create).not.toHaveBeenCalled();
    await press('Descartar selección');
    expect(previews()).toHaveLength(0);
    await press('Crear servidor');
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.create.mock.calls[0][0].icon).toBeUndefined();
  });

  it('reads missing size and MIME from the file before accepting a selection', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(new Blob(['fixture'], { type: 'image/png' })));
    vi.stubGlobal('fetch', fetch);
    mocks.pick.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: asset.uri, fileName: asset.fileName }],
    });
    await show();
    await press('Elegir imagen');
    await vi.waitFor(() =>
      expect(previews()[0]?.props.source).toEqual({ uri: asset.uri }),
    );
    expect(fetch).toHaveBeenCalledWith(asset.uri);
    await press('Crear servidor');
    expect(mocks.create.mock.calls[0][0].icon).toMatchObject({
      uri: asset.uri,
      mimeType: 'image/png',
      size: 7,
    });
  });

  it('does not assume a valid format when metadata and the file MIME are unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(new Blob(['fixture']))),
    );
    mocks.pick.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: asset.uri }],
    });
    await show();
    await press('Elegir imagen');
    await vi.waitFor(() =>
      expect(
        view.container.queryAll(
          node => node.type === 'Text' && node.props.accessibilityRole === 'alert',
        ),
      ).not.toHaveLength(0),
    );
    expect(previews()).toHaveLength(0);
    expect(
      view.container.queryAll(
        node => node.type === 'Text' && node.props.accessibilityRole === 'alert',
      ),
    ).not.toHaveLength(0);
    await press('Crear servidor');
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('replaces a valid selection and preserves its preview on an upload failure', async () => {
    await show();
    await press('Elegir imagen');
    mocks.pick.mockResolvedValueOnce({
      canceled: false,
      assets: [{ ...asset, uri: 'file:///replacement.webp', mimeType: 'image/webp' }],
    });
    await press('Elegir imagen');
    mocks.create.mockRejectedValueOnce(new Error('private-provider-secret'));
    await press('Crear servidor');
    expect(previews()[0].props.source).toEqual({
      uri: 'file:///replacement.webp',
    });
    expect(
      view.container
        .queryAll(node => node.type === 'Text')
        .some(node => node.children.join('').includes('private-provider-secret')),
    ).toBe(false);
  });

  it('renders the persisted list icon and falls back after a native image error', async () => {
    mocks.list.mockResolvedValue({
      servers: [{ ...detail, iconUrl: 'https://images.example.test/server.png' }],
      nextCursor: null,
    });
    view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => view.render(<ServerList create={vi.fn()} open={vi.fn()} />));
    expect(previews()[0].props.source).toEqual({
      uri: 'https://images.example.test/server.png',
    });
    await act(async () => previews()[0].props.onError());
    expect(text(view.container, 'LA')).toBeDefined();
  });
});
