import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import {
  clearActiveSession,
  setActiveSession,
  mockServersAdapter,
  ServerSettingsError,
  ServerMetadataSessionProvider,
  useServerMetadataSession,
  type ServerSettings,
  type ServerDetail,
} from '@discordia/shared';
import {
  deferred,
  session,
  serverId,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { ServerSettingsPanel } from './ServerSettingsPanel';
const media = vi.hoisted(() => ({
  prepare: vi.fn(),
  dispose: vi.fn(),
  export: vi.fn(),
}));
vi.mock('./settingsImages', () => ({
  prepareSettingsImage: media.prepare,
  exportSettingsBanner: media.export,
}));
let metadata: ReturnType<typeof useServerMetadataSession>['coordinator'];
function MetadataProbe() {
  const { coordinator } = useServerMetadataSession();
  useEffect(() => {
    metadata = coordinator;
  }, [coordinator]);
  return null;
}
const baseline: ServerSettings = {
  serverId,
  name: 'Group',
  settingsVersion: '7',
  iconUrl: 'https://images.example/icon.png',
  bannerUrl: 'https://images.example/banner.png',
};
const detail: ServerDetail = {
  id: serverId,
  name: 'Group',
  settingsVersion: '7',
  ownerMembershipId: session.identity.userId,
  orderVersion: '1',
  channels: [],
  categories: [],
  canManageServerSettings: true,
};
function setup(allowed = true, provider = false) {
  const readSettings = vi.fn().mockResolvedValue(baseline);
  const updateSettings = vi
    .fn()
    .mockResolvedValue({ ...baseline, name: 'Saved', settingsVersion: '8' });
  const open = vi
    .fn()
    .mockResolvedValue({ ...detail, name: 'Saved', settingsVersion: '8' });
  const adapter = {
    ...mockServersAdapter,
    settings: { readSettings, updateSettings },
    open,
  };
  const panel = (active = true, canManage = allowed) => (
    <ServerSettingsPanel
      server={{ ...detail, canManageServerSettings: canManage }}
      adapter={adapter}
      active={active}
    />
  );
  const view = render(
    provider ? (
      <ServerMetadataSessionProvider adapter={adapter}>
        <MetadataProbe />
        {panel()}
      </ServerMetadataSessionProvider>
    ) : (
      panel()
    ),
  );
  return { ...view, readSettings, updateSettings, open, panel };
}
beforeEach(() => {
  setActiveSession(session);
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.restoreAllMocks();
});
const ready = () =>
  waitFor(() =>
    expect(screen.getByLabelText('Nombre del servidor')).toHaveValue('Group'),
  );
const edit = (value = 'Saved') =>
  fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
    target: { value },
  });
const save = () =>
  fireEvent.click(
    screen.getByRole('button', { name: /Guardar cambios|Guardando/ }),
  );
it('reads current authorized values, validates names and preserves explicit cancellation', async () => {
  const h = setup();
  await ready();
  expect(
    screen.getByRole('button', { name: 'Guardar cambios' }),
  ).toBeDisabled();
  edit('x'.repeat(101));
  save();
  expect(h.updateSettings).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('100 caracteres');
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(screen.getByLabelText('Nombre del servidor')).toHaveValue('Group');
  edit();
  save();
  await screen.findByText('Cambios guardados.');
  expect(h.updateSettings).toHaveBeenCalledTimes(1);
  expect(h.updateSettings.mock.calls[0][1]).toMatchObject({
    settingsVersion: '7',
    name: 'Saved',
  });
});
it('does not read or offer an editable form without capability', () => {
  const h = setup(false);
  expect(h.readSettings).not.toHaveBeenCalled();
  expect(
    screen.queryByLabelText('Nombre del servidor'),
  ).not.toBeInTheDocument();
});
it('withdraws protected draft and controls after capability revocation', async () => {
  const h = setup();
  await ready();
  edit('Private draft');
  h.rerender(h.panel(true, false));
  expect(screen.queryByDisplayValue('Private draft')).not.toBeInTheDocument();
  expect(h.updateSettings).not.toHaveBeenCalled();
});
it('retains a draft across section hiding and blocks duplicate saves', async () => {
  const h = setup();
  await ready();
  edit();
  h.rerender(h.panel(false));
  h.rerender(h.panel());
  expect(screen.getByLabelText('Nombre del servidor')).toHaveValue('Saved');
  const pending = deferred<ServerSettings>();
  h.updateSettings.mockReturnValue(pending.promise);
  save();
  save();
  expect(h.updateSettings).toHaveBeenCalledTimes(1);
  await act(async () =>
    pending.resolve({ ...baseline, name: 'Saved', settingsVersion: '8' }),
  );
});
it('serializes explicit image removals and can discard a replacement/removal back to keep', async () => {
  const h = setup();
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Quitar ícono' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Descartar selección de ícono' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Quitar banner' }));
  save();
  await screen.findByText('Cambios guardados.');
  expect(h.updateSettings.mock.calls[0][1]).toMatchObject({
    icon: { action: 'keep' },
    banner: { action: 'remove' },
  });
});
it('preserves the previous image on picker cancellation and blocks a rejected candidate until discard', async () => {
  const h = setup();
  await ready();
  const input = screen.getByLabelText('Elegir ícono');
  fireEvent.change(input, { target: { files: [] } });
  expect(media.prepare).not.toHaveBeenCalled();
  media.prepare.mockRejectedValue(new Error('Imagen inválida'));
  fireEvent.change(input, {
    target: { files: [new File(['bad'], 'bad.png', { type: 'image/png' })] },
  });
  await screen.findByText('Imagen inválida');
  edit();
  save();
  expect(h.updateSettings).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole('button', { name: 'Descartar selección de ícono' }),
  );
  save();
  await screen.findByText('Cambios guardados.');
});
it('retires a late decoded candidate on navigation and releases it', async () => {
  const h = setup();
  await ready();
  const pending = deferred<unknown>();
  media.prepare.mockReturnValue(pending.promise);
  fireEvent.change(screen.getByLabelText('Elegir ícono'), {
    target: { files: [new File(['x'], 'icon.png', { type: 'image/png' })] },
  });
  h.rerender(h.panel(false));
  await act(async () =>
    pending.resolve({
      upload: {},
      bitmap: { width: 1200, height: 1200 },
      dispose: media.dispose,
    }),
  );
  expect(media.dispose).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByText('Descartar selección de ícono'),
  ).not.toBeInTheDocument();
});
it.each(['upload', 'temporary'] as const)(
  'preserves draft after confirmed %s failure and permits a corrected retry',
  async (code) => {
    const h = setup();
    await ready();
    h.updateSettings.mockRejectedValueOnce(new ServerSettingsError(code));
    edit();
    save();
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getByLabelText('Nombre del servidor')).toHaveValue('Saved');
    save();
    await screen.findByText('Cambios guardados.');
  },
);
it.each(['conflict', 'uncertain'] as const)(
  'requires explicit reload after %s and never automatically retries PATCH',
  async (code) => {
    const h = setup();
    await ready();
    h.updateSettings.mockRejectedValueOnce(new ServerSettingsError(code));
    edit();
    save();
    await screen.findByRole('button', { name: 'Cargar configuración vigente' });
    expect(
      screen.getByRole('button', { name: 'Guardar cambios' }),
    ).toBeDisabled();
    if (code === 'uncertain') {
      fireEvent.click(screen.getByRole('button', { name: 'Consultar estado' }));
      await waitFor(() => expect(h.readSettings).toHaveBeenCalledTimes(2));
    }
    expect(h.updateSettings).toHaveBeenCalledTimes(1);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(
      screen.getByRole('button', { name: 'Cargar configuración vigente' }),
    );
    await ready();
  },
);
it('keeps acknowledged success when navigation refresh fails and retries only reads', async () => {
  const h = setup(true, true);
  await ready();
  h.open.mockRejectedValue(new Error('offline'));
  edit();
  save();
  await screen.findByText('Cambios guardados.');
  await screen.findByRole('button', { name: 'Reintentar vista' });
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar vista' }));
  expect(h.updateSettings).toHaveBeenCalledTimes(1);
});
it('preserves same-session drafts on token renewal and retires them on replacement login', async () => {
  setup();
  await ready();
  edit('Draft');
  act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
  expect(screen.getByLabelText('Nombre del servidor')).toHaveValue('Draft');
  act(() =>
    setActiveSession({
      ...session,
      identity: { ...session.identity, sessionId: 'new-session' },
    }),
  );
  await ready();
});

it('preserves dirty and rejected image drafts across a newer observed revision', async () => {
  const h = setup(true, true);
  await ready();
  edit('Mine');
  media.prepare.mockRejectedValue(new Error('Imagen inválida'));
  fireEvent.change(screen.getByLabelText('Elegir ícono'), {
    target: { files: [new File(['bad'], 'bad.png', { type: 'image/png' })] },
  });
  await screen.findByText('Imagen inválida');
  act(() =>
    metadata?.observe({ ...baseline, name: 'Remote', settingsVersion: '9' }),
  );
  expect(screen.getByLabelText('Nombre del servidor')).toHaveValue('Mine');
  expect(screen.getByText('Imagen inválida')).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Guardar cambios' }),
  ).toBeDisabled();
  expect(h.updateSettings).not.toHaveBeenCalled();
});
it('cancels a prepared banner without discarding its prior image or sending a write', async () => {
  const h = setup();
  await ready();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  media.prepare.mockResolvedValue({
    upload: { mimeType: 'image/png' },
    bitmap: { width: 1200, height: 1200 },
    dispose: media.dispose,
  });
  fireEvent.change(screen.getByLabelText('Elegir banner'), {
    target: { files: [new File(['x'], 'source.png', { type: 'image/png' })] },
  });
  await screen.findByRole('heading', { name: 'Recortar banner' });
  expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'open');
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar recorte' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('heading', { name: 'Recortar banner' }),
    ).not.toBeInTheDocument(),
  );
  expect(media.dispose).toHaveBeenCalledTimes(1);
  expect(h.updateSettings).not.toHaveBeenCalled();
  expect(screen.getByAltText('Banner del servidor')).toHaveAttribute(
    'src',
    baseline.bannerUrl,
  );
});
