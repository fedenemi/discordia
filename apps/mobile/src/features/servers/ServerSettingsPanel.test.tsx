import { act, useEffect } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  mockServersAdapter,
  ServerSettingsError,
  ServerMetadataSessionProvider,
  useServerMetadataSession,
  type ServerDetail,
  type ServerSettings,
} from '@discordia/shared';
import {
  deferred,
  session,
  serverId,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { ServerSettingsPanel } from './ServerSettingsPanel';
import { ServerIconPickerError } from '../../core/mobileServerIconPicker';
let metadata: ReturnType<typeof useServerMetadataSession>['coordinator'];
function MetadataProbe() {
  const { coordinator } = useServerMetadataSession();
  useEffect(() => {
    metadata = coordinator;
  }, [coordinator]);
  return null;
}
const platform = vi.hoisted(() => ({
  choose: vi.fn(),
  crop: vi.fn(),
  release: vi.fn(),
  alert: vi.fn(),
  change: undefined as undefined | ((state: string) => void),
}));
vi.mock('../../core/mobileSettingsImages', () => ({
  chooseSettingsImage: platform.choose,
  cropSettingsBanner: platform.crop,
  releaseSettingsCrop: platform.release,
}));
vi.mock('react-native', async () => ({
  ...(await import('../../../tests/nativePresentation')).nativePresentation,
  AppState: {
    currentState: 'active',
    addEventListener: (_event: string, fn: (state: string) => void) => {
      platform.change = fn;
      return { remove: vi.fn() };
    },
  },
  Alert: { alert: platform.alert },
}));
vi.mock('expo-image-picker', () => ({}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const baseline: ServerSettings = {
  serverId,
  name: 'Group',
  settingsVersion: '7',
  iconUrl: 'https://example.test/icon',
  bannerUrl: 'https://example.test/banner',
};
const server: ServerDetail = {
  id: serverId,
  name: 'Group',
  settingsVersion: '7',
  ownerMembershipId: session.identity.userId,
  orderVersion: '1',
  channels: [],
  categories: [],
  canManageServerSettings: true,
};
let root: Root;
function button(name: string) {
  const found = root.container
    .queryAll(node => node.type === 'Pressable')
    .find(
      node =>
        node.props.accessibilityLabel === name ||
        node
          .queryAll(child => child.type === 'Text')
          .some(
            child =>
              child.children.join('') === name ||
              (name === 'Guardar cambios' && child.children.join('') === 'Guardando…'),
          ),
    );
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}
function input() {
  return root.container.queryAll(
    node =>
      node.type === 'TextInput' &&
      node.props.accessibilityLabel === 'Nombre del servidor',
  )[0];
}
function text(value: string) {
  return root.container
    .queryAll(node => node.type === 'Text')
    .some(node => node.children.join('').includes(value));
}
async function press(name: string) {
  await act(async () => {
    const target = button(name);
    if (!target.props.disabled) target.props.onPress();
  });
}
async function edit(name = 'Saved') {
  await act(async () => input().props.onChangeText(name));
}
async function setup(allowed = true, provider = false) {
  const readSettings = vi.fn().mockResolvedValue(baseline);
  const updateSettings = vi
    .fn()
    .mockResolvedValue({ ...baseline, name: 'Saved', settingsVersion: '8' });
  const open = vi
    .fn()
    .mockResolvedValue({ ...server, name: 'Saved', settingsVersion: '8' });
  const adapter = {
    ...mockServersAdapter,
    settings: { readSettings, updateSettings },
    open,
  };
  const panel = (active = true, canManage = allowed) => (
    <ServerSettingsPanel
      server={{ ...server, canManageServerSettings: canManage }}
      adapter={adapter}
      active={active}
    />
  );
  await act(async () => {
    root = createRoot({ textComponentTypes: ['Text'] });
    root.render(
      provider ? (
        <ServerMetadataSessionProvider adapter={adapter}>
          <MetadataProbe />
          {panel()}
        </ServerMetadataSessionProvider>
      ) : (
        panel()
      ),
    );
  });
  return { readSettings, updateSettings, panel, open };
}
beforeEach(() => {
  setActiveSession(session);
  vi.clearAllMocks();
  platform.choose.mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  clearActiveSession();
});
it('reads protected values, validates invalid names and cancels without a write', async () => {
  const h = await setup();
  expect(input().props.value).toBe('Group');
  expect(button('Guardar cambios').props.disabled).toBe(true);
  await edit('a\nb');
  await press('Guardar cambios');
  expect(h.updateSettings).not.toHaveBeenCalled();
  expect(text('imprimibles')).toBe(true);
  await press('Cancelar');
  expect(input().props.value).toBe('Group');
  await edit();
  await press('Guardar cambios');
  expect(text('Cambios guardados.')).toBe(true);
});
it('does not read or expose editable controls without capability', async () => {
  const h = await setup(false);
  expect(h.readSettings).not.toHaveBeenCalled();
  expect(input()).toBeUndefined();
});
it('withdraws private draft on permission loss', async () => {
  const h = await setup();
  await edit('Private');
  await act(async () => root.render(h.panel(true, false)));
  expect(input()).toBeUndefined();
  expect(h.updateSettings).not.toHaveBeenCalled();
});
it('preserves draft while switching sections and captures only one save', async () => {
  const h = await setup();
  await edit();
  await act(async () => root.render(h.panel(false)));
  await act(async () => root.render(h.panel()));
  expect(input().props.value).toBe('Saved');
  const pending = deferred<ServerSettings>();
  h.updateSettings.mockReturnValue(pending.promise);
  await press('Guardar cambios');
  await press('Guardar cambios');
  expect(h.updateSettings).toHaveBeenCalledTimes(1);
  await act(async () =>
    pending.resolve({ ...baseline, name: 'Saved', settingsVersion: '8' }),
  );
});
it('maps removal and discard to explicit remove and keep', async () => {
  const h = await setup();
  await press('Quitar ícono');
  await press('Descartar selección de ícono');
  await press('Quitar banner');
  await press('Guardar cambios');
  expect(h.updateSettings.mock.calls[0][1]).toMatchObject({
    icon: { action: 'keep' },
    banner: { action: 'remove' },
  });
});
it('preserves selected imagery on picker cancellation and blocks invalid candidates', async () => {
  const h = await setup();
  await press('Cambiar ícono');
  expect(text('Descartar selección de ícono')).toBe(false);
  platform.choose.mockRejectedValue(new Error('Imagen inválida'));
  await press('Cambiar ícono');
  expect(text('Imagen inválida')).toBe(true);
  await edit();
  await press('Guardar cambios');
  expect(h.updateSettings).not.toHaveBeenCalled();
  await press('Descartar selección de ícono');
  await press('Guardar cambios');
  expect(text('Cambios guardados.')).toBe(true);
});
it('ignores a late selection after its section closes', async () => {
  const h = await setup();
  const pending = deferred<unknown>();
  platform.choose.mockReturnValue(pending.promise);
  await press('Cambiar ícono');
  await act(async () => root.render(h.panel(false)));
  await act(async () =>
    pending.resolve({
      upload: {
        kind: 'native',
        uri: 'file:///late.png',
        fileName: 'late.png',
        mimeType: 'image/png',
        size: 100,
      },
      width: 1200,
      height: 1200,
    }),
  );
  expect(text('Descartar selección de ícono')).toBe(false);
});
it('cancels crop without changing draft and retires it on background', async () => {
  await setup();
  platform.choose.mockResolvedValue({
    upload: {
      kind: 'native',
      uri: 'file:///source.png',
      fileName: 'source.png',
      mimeType: 'image/png',
      size: 100,
    },
    width: 1200,
    height: 1200,
  });
  await press('Cambiar banner');
  expect(text('Recortar banner')).toBe(true);
  await press('Cancelar recorte');
  expect(text('Descartar selección de banner')).toBe(false);
  await press('Cambiar banner');
  await act(async () => platform.change?.('background'));
  expect(text('Recortar banner')).toBe(false);
});
it('deletes late crop output without installing it after departure', async () => {
  const h = await setup();
  platform.choose.mockResolvedValue({
    upload: {
      kind: 'native',
      uri: 'file:///source.png',
      fileName: 'source.png',
      mimeType: 'image/png',
      size: 100,
    },
    width: 1200,
    height: 1200,
  });
  await press('Cambiar banner');
  const pending = deferred<unknown>();
  platform.crop.mockReturnValue(pending.promise);
  await press('Usar recorte');
  await act(async () => root.render(h.panel(false)));
  const upload = {
    kind: 'native',
    uri: 'file:///crop.png',
    fileName: 'crop.png',
    mimeType: 'image/png',
    size: 100,
  };
  await act(async () => pending.resolve(upload));
  expect(platform.release).toHaveBeenCalledWith(upload);
  expect(text('Descartar selección de banner')).toBe(false);
});
it.each(['upload', 'temporary'] as const)(
  'retains edits and permits explicit retry after %s failure',
  async code => {
    const h = await setup();
    h.updateSettings.mockRejectedValueOnce(new ServerSettingsError(code));
    await edit();
    await press('Guardar cambios');
    expect(input().props.value).toBe('Saved');
    await press('Guardar cambios');
    expect(text('Cambios guardados.')).toBe(true);
  },
);
it.each(['conflict', 'uncertain'] as const)(
  'requires read recovery/reload after %s without repeating PATCH',
  async code => {
    const h = await setup();
    h.updateSettings.mockRejectedValueOnce(new ServerSettingsError(code));
    await edit();
    await press('Guardar cambios');
    expect(button('Guardar cambios').props.disabled).toBe(true);
    if (code === 'uncertain') await press('Consultar estado');
    expect(h.updateSettings).toHaveBeenCalledTimes(1);
    await press('Cargar configuración vigente');
    const actions = platform.alert.mock.calls.at(-1)?.[2] as { onPress?: () => void }[];
    await act(async () => actions.at(-1)?.onPress?.());
    expect(input().props.value).toBe('Group');
  },
);
it('retains token-renewal draft but replaces it on another login', async () => {
  await setup();
  await edit('Draft');
  await act(async () => setActiveSession({ ...session, accessToken: 'renewed' }));
  expect(input().props.value).toBe('Draft');
  await act(async () =>
    setActiveSession({
      ...session,
      identity: { ...session.identity, sessionId: 'replacement' },
    }),
  );
  expect(input().props.value).toBe('Group');
});

it('keeps acknowledged success when navigation refresh fails', async () => {
  const h = await setup(true, true);
  h.open.mockRejectedValue(new Error('offline'));
  await edit();
  await press('Guardar cambios');
  expect(text('Cambios guardados.')).toBe(true);
  await press('Reintentar vista');
  expect(h.updateSettings).toHaveBeenCalledTimes(1);
});
it('preserves dirty/rejected draft when another member saves a newer revision', async () => {
  const h = await setup(true, true);
  await edit('Mine');
  platform.choose.mockRejectedValue(new Error('Imagen inválida'));
  await press('Cambiar ícono');
  await act(async () =>
    metadata?.observe({ ...baseline, name: 'Remote', settingsVersion: '9' }),
  );
  expect(input().props.value).toBe('Mine');
  expect(text('Imagen inválida')).toBe(true);
  expect(button('Guardar cambios').props.disabled).toBe(true);
  expect(h.updateSettings).not.toHaveBeenCalled();
});
it('keeps text editing usable after photo permission denial', async () => {
  const h = await setup();
  platform.choose.mockRejectedValue(new ServerIconPickerError('permission_denied'));
  await press('Cambiar ícono');
  expect(text('permiso para elegir')).toBe(true);
  await edit();
  await press('Guardar cambios');
  expect(h.updateSettings).toHaveBeenCalledTimes(1);
});
it('applies a valid crop and releases its owned file after acknowledgement', async () => {
  const h = await setup();
  const upload = {
    kind: 'native',
    uri: 'file:///crop.png',
    fileName: 'crop.png',
    mimeType: 'image/png',
    size: 100,
  };
  platform.choose.mockResolvedValue({
    upload: { ...upload, uri: 'file:///source.png' },
    width: 1280,
    height: 1280,
  });
  platform.crop.mockResolvedValue(upload);
  await press('Cambiar banner');
  for (let i = 0; i < 11; i++) await press('Mayor proporción');
  await press('Usar recorte');
  expect(platform.crop.mock.calls[0][1]).toMatchObject({ width: 1280, height: 320 });
  await press('Guardar cambios');
  expect(h.updateSettings.mock.calls[0][1].banner).toEqual({ action: 'replace', upload });
  expect(platform.release).toHaveBeenCalledWith(upload);
});
