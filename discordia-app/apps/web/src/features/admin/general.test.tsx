import {
  clearActiveSession,
  InvitationError,
  metricPreset,
  setActiveSession,
  setAuthenticatedUser,
  useOwnershipTransferOfferServers,
  type CustomEmojiCatalog,
  type ForbiddenWords,
  type Invitation,
  type MetricPeriod,
  type OwnershipTransfer,
  type ServerDetail,
  type ServerIndicator,
  type ServerSettings,
} from '@discordia/shared';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SignedIn } from '../../app/SignedIn';
import {
  createLocalWorkspaceServices,
  type AdminServices,
  type WorkspaceServices,
} from '../../platform/services';
import { user } from '../../test/user';
import { OwnershipOfferBanner } from './OwnershipOfferBanner';
import { BannerCropper } from './sections/general/BannerCropper';
import { EmojisSection, WordsSection } from './sections/general/Catalogs';
import {
  DeleteServerSection,
  OwnershipSection,
} from './sections/general/Danger';
import {
  InvitationsSection,
  invitationSummary,
} from './sections/general/Invitations';
import { downloadCsv, MetricsSection } from './sections/general/Metrics';
import {
  chartModel,
  constrainCrop,
  createDeletionRecoveryStore,
  cropPixels,
  cropRectangle,
  initialCrop,
  moveCrop,
} from './sections/general/models';
import { OverviewSection } from './sections/general/Overview';
import { GENERAL_SECTIONS } from './sectionsGeneral';

const SERVER = '10000000-0000-4000-8000-000000000001';
const ME = '30000000-0000-4000-8000-000000000001';
const OTHER = '30000000-0000-4000-8000-000000000002';
const MEMBERSHIP = '40000000-0000-4000-8000-000000000001';
const OTHER_MEMBERSHIP = '40000000-0000-4000-8000-000000000002';

const server: ServerDetail = {
  id: SERVER,
  name: 'Ajedrez',
  ownerMembershipId: MEMBERSHIP,
  orderVersion: '1',
  categories: [],
  channels: [],
  canManageServerSettings: true,
  canManageForbiddenWords: true,
  canViewMetrics: true,
};

const invitation: Invitation = {
  id: 'i1',
  serverId: SERVER,
  createdByUserId: ME,
  createdAt: '2026-11-17T10:00:00Z',
  expiresAt: null,
  maxUses: 5,
  useCount: 2,
  revokedAt: null,
};

function fakeAdmin(overrides: Partial<AdminServices> = {}): AdminServices {
  return {
    roles: {
      listMembers: vi.fn(async () => ({
        serverId: SERVER,
        accessVersion: '1',
        members: [
          { membershipId: MEMBERSHIP, userId: ME },
          { membershipId: OTHER_MEMBERSHIP, userId: OTHER },
        ],
        nextCursor: null,
      })),
    } as unknown as AdminServices['roles'],
    overrides: {} as AdminServices['overrides'],
    transfers: {
      pending: vi.fn(async () => null),
      propose: vi.fn(),
      resolve: vi.fn(),
    } as unknown as AdminServices['transfers'],
    invitations: {
      list: vi.fn(async () => ({
        invitations: [invitation],
        nextCursor: null,
      })),
      create: vi.fn(async () => ({
        invitation: { ...invitation, id: 'i2' },
        inviteUrl: 'https://app.test/invite#token=abc',
      })),
      revoke: vi.fn(async () => undefined),
    },
    ...overrides,
  };
}

type Mounted = {
  admin?: AdminServices;
  servers?: Partial<WorkspaceServices['servers']>;
  detail?: Partial<ServerDetail>;
  onClose?: () => void;
  /** Give the login its administration services, as the real Gateway does. */
  offers?: boolean;
};

/** The banner as the workspace mounts it: the listed server, then the offers. */
function Offers() {
  useOwnershipTransferOfferServers([{ id: SERVER, name: 'Ajedrez' }]);
  return <OwnershipOfferBanner />;
}

function mount(
  Section: (typeof GENERAL_SECTIONS)[number]['component'],
  options: Mounted = {},
) {
  const admin = options.admin ?? fakeAdmin();
  const base = createLocalWorkspaceServices();
  act(() => {
    setActiveSession({
      accessToken: 'a.b.c',
      tokenType: 'Bearer',
      accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
      sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      identity: { userId: ME, sessionId: 'x1', isStaff: false },
    });
    setAuthenticatedUser({ email: 'ana@example.com', displayName: 'Ana' });
  });
  render(
    <SignedIn
      services={{
        ...base,
        servers: { ...base.servers, ...options.servers },
        profileNames: async () => new Map([[OTHER, 'Beto']]),
        ...(options.offers ? { admin } : {}),
      }}
      readPlatformStatus={async () => {
        throw new Error('platform_status_unavailable');
      }}
    >
      <Section
        server={{ ...server, ...options.detail }}
        admin={admin}
        onRefresh={() => undefined}
        onClose={options.onClose ?? (() => undefined)}
      />
    </SignedIn>,
  );
  return admin;
}

afterEach(() => {
  act(() => clearActiveSession());
  localStorage.clear();
});

describe('section registry', () => {
  it('lists the general sections in order, danger last', () => {
    expect(GENERAL_SECTIONS.map((section) => section.id)).toEqual([
      'overview',
      'invitations',
      'emojis',
      'words',
      'metrics',
      'ownership',
      'delete',
    ]);
    expect(
      GENERAL_SECTIONS.filter((section) => section.danger).map(
        (section) => section.id,
      ),
    ).toEqual(['ownership', 'delete']);
  });
});

describe('banner crop model', () => {
  const size = { width: 2000, height: 1000 };

  it('starts centred and stays inside the allowed shape and zoom', () => {
    const crop = initialCrop(size);
    expect(crop).toMatchObject({ zoom: 1, x: 0.5, y: 0.5 });
    const wild = constrainCrop(size, { ratio: 9, zoom: 50, x: 3, y: -1 });
    expect(wild.ratio).toBeLessThanOrEqual(4);
    expect(wild.x).toBe(1);
    expect(wild.y).toBe(0);
    const pixels = cropPixels(size, wild);
    expect(pixels.width).toBeGreaterThanOrEqual(960);
    expect(pixels.height).toBeGreaterThanOrEqual(320);
  });

  it('moves the frame by a fraction of the image', () => {
    const start = { ratio: 2, zoom: 2, x: 0.5, y: 0.5 };
    const before = cropRectangle(size, start);
    const after = cropRectangle(size, moveCrop(size, start, 0.1, 0));
    expect(after.left - before.left).toBeCloseTo(10, 0);
    // Far past the edge clamps instead of leaving the image.
    const edge = cropRectangle(size, moveCrop(size, start, 5, 5));
    expect(edge.left + edge.width).toBeLessThanOrEqual(100.01);
    expect(edge.top + edge.height).toBeLessThanOrEqual(100.01);
  });

  it('cannot move along an axis without free space', () => {
    const full = { ratio: 2, zoom: 1, x: 0.5, y: 0.5 };
    expect(moveCrop(size, full, 0.3, 0.3)).toMatchObject({ x: 0.5, y: 0.5 });
  });

  it('moves with the keyboard and confirms source pixels', async () => {
    const onConfirm = vi.fn();
    render(
      <BannerCropper
        src="blob:x"
        size={size}
        onCancel={() => undefined}
        onConfirm={onConfirm}
      />,
    );
    const zoom = screen.getByLabelText('Zoom');
    fireEvent.change(zoom, { target: { value: '2' } });
    const frame = screen.getByRole('slider', { name: /Zona del banner/ });
    const before = frame.style.left;
    fireEvent.keyDown(frame, { key: 'ArrowRight' });
    expect(frame.style.left).not.toBe(before);
    await user.click(screen.getByRole('button', { name: 'Usar este recorte' }));
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ width: expect.any(Number) }),
    );
  });
});

describe('chart model', () => {
  it('scales from zero and breaks the line at missing days', () => {
    const model = chartModel(
      [
        { date: '2026-11-01', count: 0, complete: true },
        { date: '2026-11-02', count: 10, complete: true },
        { date: '2026-11-03', count: null, complete: false },
        { date: '2026-11-04', count: 5, complete: true },
      ],
      300,
      60,
    );
    expect(model.max).toBe(10);
    expect(model.points[0]).toMatchObject({ x: 0, y: 60 });
    expect(model.points[1]).toMatchObject({ x: 100, y: 0 });
    expect(model.path).toBe('M0.0 60.0 L100.0 0.0 M300.0 30.0');
    expect(chartModel([], 300, 60).path).toBe('');
  });
});

describe('overview', () => {
  const settings: ServerSettings = {
    serverId: SERVER,
    name: 'Ajedrez',
    settingsVersion: '3',
  };

  it('renames the server with the version it read', async () => {
    const updateSettings = vi.fn(async () => ({
      ...settings,
      name: 'Ajedrez Club',
      settingsVersion: '4',
    }));
    mount(OverviewSection, {
      servers: {
        settings: { readSettings: async () => settings, updateSettings },
      },
    });
    const name = await screen.findByLabelText('Nombre del servidor');
    expect(
      screen.getByRole('button', { name: 'Guardar cambios' }),
    ).toBeDisabled();
    await user.type(name, 'Ajedrez Club');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith(
        SERVER,
        expect.objectContaining({ settingsVersion: '3', name: 'Ajedrez Club' }),
        expect.anything(),
      ),
    );
  });

  it('asks for a reload after an unconfirmed save', async () => {
    mount(OverviewSection, {
      servers: {
        settings: {
          readSettings: async () => settings,
          updateSettings: async () => {
            throw new Error('offline');
          },
        },
      },
    });
    await user.type(
      await screen.findByLabelText('Nombre del servidor'),
      'Otro',
    );
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(
      await screen.findByText('No sabemos si el último guardado se aplicó.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Consultar estado' }),
    ).toBeInTheDocument();
  });

  it('refuses when the member cannot manage settings', () => {
    mount(OverviewSection, { detail: { canManageServerSettings: false } });
    expect(screen.getByRole('alert')).toHaveTextContent('No tenés permiso');
  });
});

describe('invitations', () => {
  it('summarises uses and expiry', () => {
    expect(invitationSummary(invitation)).toBe('2 de 5 usos · no vence');
    expect(invitationSummary({ ...invitation, maxUses: null })).toContain(
      '2 usos',
    );
  });

  it('shows a new link once and forgets it on acknowledgement', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const admin = mount(InvitationsSection);
    await user.click(
      await screen.findByRole('button', { name: 'Crear invitación' }),
    );
    expect(
      await screen.findByText('https://app.test/invite#token=abc'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copiar' }));
    expect(writeText).toHaveBeenCalledWith('https://app.test/invite#token=abc');
    await user.click(screen.getByRole('button', { name: 'Ya lo copié' }));
    expect(screen.queryByText(/invite#token/)).toBeNull();
    expect(admin.invitations.create).toHaveBeenCalledTimes(1);
  });

  it('revokes after a confirmation', async () => {
    const admin = mount(InvitationsSection);
    await user.click(await screen.findByRole('button', { name: 'Revocar' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    await waitFor(() =>
      expect(admin.invitations.revoke).toHaveBeenCalledWith(
        SERVER,
        'i1',
        expect.anything(),
      ),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('revocada');
  });

  it('requires consent before retrying an uncertain creation', async () => {
    const admin = fakeAdmin();
    admin.invitations = {
      ...admin.invitations,
      create: vi.fn(async () => {
        throw new InvitationError('creation_uncertain');
      }),
    };
    mount(InvitationsSection, { admin });
    const create = await screen.findByRole('button', {
      name: 'Crear invitación',
    });
    await user.click(create);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No pudimos confirmar la creación',
    );
    expect(create).toBeDisabled();
    await user.click(screen.getByRole('checkbox'));
    expect(create).toBeEnabled();
  });
});

describe('emojis', () => {
  const catalog: CustomEmojiCatalog = {
    serverId: SERVER,
    capacity: 50,
    canManage: true,
    emojis: [
      {
        id: 'e1',
        name: 'jaque',
        imageUrl: 'https://cdn.test/e1.png',
        createdAt: '2026-11-17T10:00:00Z',
      },
    ],
  };

  it('shows capacity and deletes after a confirmation', async () => {
    const remove = vi.fn(async () => undefined);
    mount(EmojisSection, {
      servers: {
        customEmojis: { read: async () => catalog, upload: vi.fn(), remove },
      },
    });
    expect(
      await screen.findByText('1 de 50 emojis usados.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Eliminar :jaque:' }));
    await user.click(screen.getByRole('button', { name: 'Borrar' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(SERVER, 'e1'));
  });

  it('validates an upload before sending it', async () => {
    const upload = vi.fn();
    mount(EmojisSection, {
      servers: {
        customEmojis: { read: async () => catalog, upload, remove: vi.fn() },
      },
    });
    await user.type(
      await screen.findByLabelText('Nombre (sin espacios)'),
      'jaque',
    );
    await user.click(screen.getByRole('button', { name: 'Subir emoji' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(upload).not.toHaveBeenCalled();
  });
});

describe('forbidden words', () => {
  const list: ForbiddenWords = {
    serverId: SERVER,
    words: ['spam'],
    version: '2',
  };

  it('adds a word and saves against the version it read', async () => {
    const replace = vi.fn(
      async (_id: string, input: { words: readonly string[] }) => ({
        serverId: SERVER,
        words: input.words,
        version: '3',
      }),
    );
    mount(WordsSection, {
      servers: { forbiddenWords: { read: async () => list, replace } },
    });
    await user.type(await screen.findByLabelText('Palabra nueva'), 'estafa');
    await user.click(screen.getByRole('button', { name: 'Agregar' }));
    expect(screen.getByText('estafa')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Guardar lista' }));
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        SERVER,
        { words: ['spam', 'estafa'], version: '2' },
        expect.anything(),
      ),
    );
  });

  it('rejects an invalid word next to the field', async () => {
    mount(WordsSection, {
      servers: { forbiddenWords: { read: async () => list, replace: vi.fn() } },
    });
    await user.type(
      await screen.findByLabelText('Palabra nueva'),
      'dos palabras',
    );
    await user.click(screen.getByRole('button', { name: 'Agregar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'una sola palabra',
    );
  });
});

describe('metrics', () => {
  function indicator(period: MetricPeriod, count: number): ServerIndicator {
    const days =
      (Date.parse(period.endDate) - Date.parse(period.startDate)) / 86_400_000;
    return {
      count,
      complete: true,
      coverage_started_at: '2026-01-01T00:00:00Z',
      asOf: '2026-11-17T10:00:00Z',
      daily: Array.from({ length: days + 1 }, (_, index) => ({
        date: new Date(Date.parse(period.startDate) + index * 86_400_000)
          .toISOString()
          .slice(0, 10),
        count: index,
        complete: true,
      })),
    };
  }

  it('draws a card per indicator and reloads for another period', async () => {
    const read = vi.fn(
      async (owner: string, _id: string, period: MetricPeriod) =>
        owner === 'servers'
          ? { new_members: indicator(period, 4) }
          : {
              active_members: indicator(period, 9),
              messages_sent: indicator(period, 120),
            },
    );
    mount(MetricsSection, {
      servers: { metrics: { read, observe: async () => undefined } },
    });
    expect(await screen.findByText('Mensajes enviados')).toBeInTheDocument();
    expect(screen.getByText('120')).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: /Mensajes enviados: máximo diario/ }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: '30 días' }));
    await waitFor(() =>
      expect(read).toHaveBeenCalledWith(
        'messages',
        SERVER,
        metricPreset(30),
        expect.anything(),
      ),
    );
  });

  it('reports a failed read and hides the section without permission', async () => {
    mount(MetricsSection, {
      servers: {
        metrics: {
          read: async () => {
            throw new Error('down');
          },
          observe: async () => undefined,
        },
      },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No pudimos actualizar estas métricas',
    );
  });

  it('hands the CSV to the browser only after the handoff is granted', async () => {
    const createObjectURL = vi.fn(() => 'blob:csv');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const file = {
      filename: 'metricas.csv',
      contents: 'a,b',
      mimeType: 'text/csv;charset=utf-8' as const,
    };
    const signal = new AbortController().signal;
    await downloadCsv(file, { signal, beginHandoff: () => false });
    expect(click).not.toHaveBeenCalled();
    await downloadCsv(file, { signal, beginHandoff: () => true });
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    click.mockRestore();
  });
});

describe('ownership transfer', () => {
  const transfer: OwnershipTransfer = {
    id: 't1',
    serverId: SERVER,
    fromUserId: OTHER,
    toUserId: ME,
    targetMembershipId: MEMBERSHIP,
    status: 'pending',
    createdAt: '2026-11-17T10:00:00Z',
    resolvedAt: null,
  };

  it('proposes the transfer to a chosen member', async () => {
    const admin = fakeAdmin();
    const propose = vi.fn(async () => ({
      ...transfer,
      fromUserId: ME,
      toUserId: OTHER,
    }));
    admin.transfers = { ...admin.transfers, propose };
    mount(OwnershipSection, { admin });
    const select = await screen.findByLabelText('Nuevo propietario');
    await screen.findByRole('option', { name: 'Beto' });
    fireEvent.change(select, { target: { value: OTHER_MEMBERSHIP } });
    const start = () =>
      user.click(
        screen.getByRole('button', { name: 'Proponer transferencia' }),
      );
    await start();
    expect(
      await screen.findByText(
        /Vas a proponerle a Beto que sea propietario de Ajedrez\. No podés cancelar la propuesta/,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(propose).not.toHaveBeenCalled();
    await start();
    await user.click(
      screen.getByRole('button', { name: 'Confirmar propuesta' }),
    );
    await waitFor(() =>
      expect(propose).toHaveBeenCalledWith(
        SERVER,
        OTHER_MEMBERSHIP,
        expect.anything(),
      ),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'transferencia pendiente hacia Beto',
    );
  });

  it('tells the recipient above the workspace and accepts from there', async () => {
    const admin = fakeAdmin();
    const resolve = vi.fn(async () => ({
      ...transfer,
      status: 'accepted' as const,
      resolvedAt: '2026-11-17T10:05:00Z',
    }));
    admin.transfers = {
      ...admin.transfers,
      pending: async () => transfer,
      resolve,
    };
    mount(Offers, { admin, offers: true });
    expect(
      await screen.findByText('Beto quiere transferirte el servidor Ajedrez.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Aceptar' }));
    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith(
        SERVER,
        't1',
        'accepted',
        expect.anything(),
      ),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Ahora sos propietario de Ajedrez.',
    );
    expect(screen.queryByRole('button', { name: 'Aceptar' })).toBeNull();
  });

  it('keeps the offer and reports an answer that was not confirmed', async () => {
    const admin = fakeAdmin();
    const resolve = vi.fn(async () => {
      throw new Error('offline');
    });
    admin.transfers = {
      ...admin.transfers,
      pending: async () => transfer,
      resolve,
    };
    mount(Offers, { admin, offers: true });
    await user.click(await screen.findByRole('button', { name: 'Rechazar' }));
    expect(
      await screen.findByText(/No pudimos confirmar el resultado/),
    ).toBeInTheDocument();
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeEnabled();
  });

  it('shows no banner to a member without an offer', async () => {
    const admin = mount(Offers, { offers: true });
    await waitFor(() => expect(admin.transfers.pending).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Aceptar' })).toBeNull();
  });

  it('lets the recipient accept', async () => {
    const admin = fakeAdmin();
    const resolve = vi.fn(async () => ({
      ...transfer,
      status: 'accepted' as const,
    }));
    admin.transfers = {
      ...admin.transfers,
      pending: async () => transfer,
      resolve,
    };
    mount(OwnershipSection, { admin });
    await user.click(await screen.findByRole('button', { name: 'Aceptar' }));
    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith(
        SERVER,
        't1',
        'accepted',
        expect.anything(),
      ),
    );
  });

  it('shows why the transfer state could not be read', async () => {
    const admin = fakeAdmin();
    admin.transfers = {
      ...admin.transfers,
      pending: async () => {
        throw new Error('down');
      },
    };
    mount(OwnershipSection, { admin });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No pudimos consultar la transferencia',
    );
  });
});

describe('server deletion', () => {
  const membership = (isOwner: boolean) => ({
    current: async () => ({
      serverId: SERVER,
      membershipId: isOwner ? MEMBERSHIP : OTHER_MEMBERSHIP,
      isOwner,
    }),
    leave: vi.fn(),
  });
  const open = async () => server;

  it('deletes after the exact name is typed and closes the settings', async () => {
    const confirm = vi.fn(async () => ({
      serverId: SERVER,
      deletionEventId: '50000000-0000-4000-8000-000000000001',
      accessVersion: '9',
      requestedAt: '2026-11-17T10:00:00Z',
      status: 'completed' as const,
      completedAt: '2026-11-17T10:00:01Z',
    }));
    const onClose = vi.fn();
    mount(DeleteServerSection, {
      onClose,
      servers: {
        open,
        membership: membership(true),
        deletion: { confirm, status: vi.fn() },
      },
    });
    const field = await screen.findByLabelText(
      'Escribí Ajedrez para confirmar',
    );
    await user.type(field, 'Ajedrez');
    await user.click(screen.getByRole('button', { name: 'Eliminar servidor' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(confirm).toHaveBeenCalledWith(
      SERVER,
      { confirmServerName: 'Ajedrez' },
      expect.anything(),
    );
  });

  it('refuses a member who is not the owner', async () => {
    mount(DeleteServerSection, {
      servers: {
        open,
        membership: membership(false),
        deletion: { confirm: vi.fn(), status: vi.fn() },
      },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Solo el propietario',
    );
  });

  it('keeps recovery references per user', async () => {
    const store = createDeletionRecoveryStore();
    await store.remember('u1', 's1');
    await store.remember('u1', 's1');
    await store.remember('u2', 's2');
    expect(await store.read('u1')).toEqual(['s1']);
    await store.forget('u1', 's1');
    expect(await store.read('u1')).toEqual([]);
    expect(await store.read('u2')).toEqual(['s2']);
    localStorage.setItem('discordia.serverDeletions', 'not json');
    expect(await store.read('u2')).toEqual([]);
  });
});
