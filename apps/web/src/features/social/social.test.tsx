import {
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
  UserBlocksProvider,
  type DirectMessagesViewModel,
  type NotificationHistoryItem,
  type OwnProfile,
} from '@discordia/shared';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SignedIn } from '../../app/SignedIn';
import {
  createLocalWorkspaceServices,
  type SocialServices,
} from '../../platform/services';
import { user } from '../../test/user';
import { NotificationCentre, SettingsDialog } from './AccountDialogs';
import {
  DirectConversationView,
  DirectHeader,
  DirectList,
} from './DirectMessages';
import { PeopleProvider } from './people';
import { ProfileCard } from './ProfileCard';

const OTHER = '22222222-2222-4222-8222-222222222222';
const ME = '11111111-1111-4111-8111-111111111111';

const profile: OwnProfile = {
  displayName: 'Ana',
  customStatus: '',
  activityPreference: 'automatic',
  avatarUrl: null,
  description: 'Hola',
  registeredAt: null,
};

function fakeSocial(overrides: Partial<SocialServices> = {}): SocialServices {
  let blocked = false;
  return {
    directs: {} as SocialServices['directs'],
    voiceRoom: {} as SocialServices['voiceRoom'],
    voicePresence: { watch: () => undefined },
    calls: {} as SocialServices['calls'],
    webPush: {
      available: true,
      permission: () => 'default',
      enable: vi.fn(async () => true),
      resume: vi.fn(async () => undefined),
      forget: vi.fn(async () => undefined),
      onOpen: () => () => undefined,
    },
    presence: {} as SocialServices['presence'],
    blocks: {
      list: vi.fn(async () => ({
        blocks: [{ userId: OTHER, blockedAt: '2026-11-17T10:00:00Z' }],
        nextCursor: null,
      })),
      state: vi.fn(async () => blocked),
      block: vi.fn(async () => {
        blocked = true;
      }),
      unblock: vi.fn(async () => {
        blocked = false;
      }),
    },
    publicProfiles: {
      readProfile: vi.fn(async (target: string) => ({
        userId: target,
        displayName: 'Beto',
        avatarUrl: null,
        description: 'Juego ajedrez',
      })),
      readMutualServers: vi.fn(async () => ({
        servers: [{ id: 's1', name: 'Ajedrez', iconUrl: null }],
        nextCursor: null,
      })),
    },
    profileSummaries: async () => new Map(),
    readProfile: vi.fn(async () => profile),
    updateProfile: vi.fn(async (input) => ({ ...profile, ...input })),
    history: {
      readMentions: vi.fn(async () => ({
        items: [],
        nextCursor: null,
        lookbackDays: 30,
      })),
      readDirect: vi.fn(async () => ({
        items: [],
        nextCursor: null,
        lookbackDays: 30,
      })),
    },
    push: {
      readSettings: vi.fn(async () => ({ pushEnabled: false })),
      writeSettings: vi.fn(async (pushEnabled: boolean) => ({ pushEnabled })),
      registerDevice: vi.fn(async () => undefined),
      deleteDevice: vi.fn(async () => undefined),
    },
    twoFactor: {
      read: vi.fn(async () => ({ enabled: false })),
      start: vi.fn(async () => ({
        provisioningUri: 'otpauth://totp/Discordia:ana?secret=JBSWY3DPEHPK3PXP',
        manualKey: 'JBSWY3DPEHPK3PXP',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      })),
      confirm: vi.fn(async () => ({
        recoveryCodes: ['aaaa-bbbb', 'cccc-dddd'],
        confirmedAt: new Date().toISOString(),
      })),
      disable: vi.fn(async () => undefined),
    },
    ...overrides,
  };
}

function mount(node: React.ReactNode, social: SocialServices) {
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
  return render(
    <SignedIn
      services={createLocalWorkspaceServices()}
      readPlatformStatus={async () => {
        throw new Error('platform_status_unavailable');
      }}
    >
      <UserBlocksProvider adapter={social.blocks}>{node}</UserBlocksProvider>
    </SignedIn>,
  );
}

afterEach(() => act(() => clearActiveSession()));

function model(
  overrides: Partial<DirectMessagesViewModel> = {},
): DirectMessagesViewModel {
  const recipient = { userId: OTHER, name: 'Beto' };
  return {
    conversations: [{ id: 'd1', recipient }],
    selected: recipient,
    messages: [
      { id: 'm1', author: 'Beto', content: 'hola', own: false },
      { id: 'm2', author: 'Ana', content: 'buenas', own: true, edited: true },
      { id: 'm3', author: 'Ana', content: '', own: true, deleted: true },
    ],
    connection: 'connected',
    loadingConversations: false,
    loadingHistory: false,
    loadingMore: false,
    hasMoreConversations: true,
    hasMoreHistory: true,
    pending: false,
    uncertain: false,
    error: null,
    draft: 'nuevo',
    select: vi.fn(),
    back: vi.fn(),
    loadMoreConversations: vi.fn(),
    loadMoreHistory: vi.fn(),
    setDraft: vi.fn(),
    send: vi.fn(),
    retry: vi.fn(),
    edit: vi.fn(),
    delete: vi.fn(),
    ...overrides,
  };
}

describe('direct messages', () => {
  it('lists conversations and opens one', async () => {
    const view = model({ selected: null });
    render(<DirectList model={view} />);
    await user.click(screen.getByRole('button', { name: /Beto/ }));
    expect(view.select).toHaveBeenCalledWith({ userId: OTHER, name: 'Beto' });
    await user.click(screen.getByRole('button', { name: 'Ver más' }));
    expect(view.loadMoreConversations).toHaveBeenCalled();
  });

  it('explains an empty or loading list', () => {
    const { rerender } = render(
      <DirectList model={model({ conversations: [] })} />,
    );
    expect(
      screen.getByText(/Todavía no hay conversaciones/),
    ).toBeInTheDocument();
    rerender(
      <DirectList
        model={model({ conversations: [], loadingConversations: true })}
      />,
    );
    expect(screen.getByText('Cargando conversaciones…')).toBeInTheDocument();
  });

  it('sends, edits and deletes in the open conversation', async () => {
    const view = model();
    render(<DirectConversationView model={view} />);
    expect(screen.getByText('Mensaje eliminado.')).toBeInTheDocument();
    expect(screen.getByText(/\(editado\)/)).toBeInTheDocument();

    const input = screen.getByLabelText('Mensaje para Beto');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(view.send).toHaveBeenCalled();
    await user.type(input, 'otro');
    expect(view.setDraft).toHaveBeenCalledWith('otro');

    await user.click(screen.getByRole('button', { name: 'Editar' }));
    await user.type(screen.getByLabelText('Editar mensaje'), 'buenas tardes');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(view.edit).toHaveBeenCalledWith('m2', 'buenas tardes');
    await user.click(screen.getByRole('button', { name: 'Eliminar' }));
    expect(view.delete).toHaveBeenCalledWith('m2');
    await user.click(
      screen.getByRole('button', { name: 'Ver mensajes anteriores' }),
    );
    expect(view.loadMoreHistory).toHaveBeenCalled();
  });

  it('offers a retry after an error or an unconfirmed send', async () => {
    const view = model({ error: 'No pudimos enviar el mensaje.' });
    const { rerender } = render(<DirectConversationView model={view} />);
    expect(screen.getByRole('status')).toHaveTextContent('No pudimos enviar');
    await user.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(view.retry).toHaveBeenCalled();
    rerender(
      <DirectConversationView
        model={model({ uncertain: true, connection: 'recovering' })}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('confirmar el envío');
  });

  it('opens the profile from the conversation header', async () => {
    const openProfile = vi.fn();
    render(
      <PeopleProvider actions={{ openProfile, openDirect: vi.fn() }}>
        <DirectHeader model={model()} />
      </PeopleProvider>,
    );
    await user.click(screen.getByRole('button', { name: /Beto/ }));
    expect(openProfile).toHaveBeenCalledWith(OTHER);
  });
});

describe('profile card', () => {
  it('shows the profile, blocks, and starts a conversation', async () => {
    const social = fakeSocial();
    const openDirect = vi.fn();
    const onClose = vi.fn();
    mount(
      <PeopleProvider actions={{ openProfile: vi.fn(), openDirect }}>
        <ProfileCard userId={OTHER} social={social} onClose={onClose} />
      </PeopleProvider>,
      social,
    );
    const dialog = within(await screen.findByRole('dialog', { name: 'Beto' }));
    expect(dialog.getByText('Juego ajedrez')).toBeInTheDocument();
    expect(await dialog.findByText('Ajedrez')).toBeInTheDocument();

    const block = await dialog.findByRole('button', { name: 'Bloquear' });
    await waitFor(() => expect(block).toBeEnabled());
    await user.click(block);
    expect(
      await dialog.findByRole('button', { name: 'Desbloquear' }),
    ).toBeInTheDocument();
    expect(social.blocks.block).toHaveBeenCalled();

    await user.click(dialog.getByRole('button', { name: 'Enviar mensaje' }));
    expect(openDirect).toHaveBeenCalledWith(
      expect.objectContaining({ userId: OTHER, name: 'Beto' }),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('hides the actions on your own profile', async () => {
    const social = fakeSocial();
    mount(
      <ProfileCard userId={ME} social={social} onClose={() => undefined} />,
      social,
    );
    await screen.findByRole('dialog', { name: 'Beto' });
    expect(screen.queryByRole('button', { name: 'Enviar mensaje' })).toBeNull();
  });
});

describe('settings', () => {
  async function openTab(social: SocialServices, tab: string) {
    mount(<SettingsDialog social={social} onClose={() => undefined} />, social);
    await user.click(screen.getByRole('radio', { name: tab }));
  }

  it('saves a profile change', async () => {
    const social = fakeSocial();
    mount(<SettingsDialog social={social} onClose={() => undefined} />, social);
    await user.type(await screen.findByLabelText('Nombre'), 'Ana Pérez');
    await user.click(screen.getByRole('button', { name: 'Guardar perfil' }));
    await waitFor(() =>
      expect(social.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ displayName: 'Ana Pérez' }),
      ),
    );
  });

  it('changes the activity preference', async () => {
    const social = fakeSocial();
    await openTab(social, 'Estado');
    await user.click(await screen.findByRole('radio', { name: /No molestar/ }));
    await waitFor(() =>
      expect(social.updateProfile).toHaveBeenCalledWith({
        activityPreference: 'do_not_disturb',
      }),
    );
  });

  it('enrols two-factor and shows the recovery codes once', async () => {
    const social = fakeSocial();
    await openTab(social, 'Seguridad');
    await user.click(
      await screen.findByRole('button', {
        name: 'Activar verificación en dos pasos',
      }),
    );
    expect(
      await screen.findByRole('img', { name: /Código QR/ }),
    ).toBeInTheDocument();
    expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Código de 6 dígitos'), '123456');
    await user.click(screen.getByRole('button', { name: 'Activar' }));
    expect(await screen.findByText('aaaa-bbbb')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ya los guardé' }));
    expect(screen.queryByText('aaaa-bbbb')).toBeNull();
    expect(social.twoFactor.confirm).toHaveBeenCalledWith('123456');
  });

  it('unblocks from the blocked list and toggles push', async () => {
    const social = fakeSocial();
    await openTab(social, 'Bloqueos');
    await user.click(
      await screen.findByRole('button', { name: 'Desbloquear' }),
    );
    await waitFor(() => expect(social.blocks.unblock).toHaveBeenCalled());

    await user.click(screen.getByRole('radio', { name: 'Avisos' }));
    const toggle = await screen.findByRole('checkbox');
    await user.click(toggle);
    await waitFor(() =>
      expect(social.push.writeSettings).toHaveBeenCalledWith(
        true,
        expect.anything(),
      ),
    );
    await user.click(
      screen.getByRole('button', { name: 'Activar en este navegador' }),
    );
    expect(social.webPush.enable).toHaveBeenCalled();
  });
});

describe('notification centre', () => {
  it('lists recent notifications and opens their destination', async () => {
    const mention: NotificationHistoryItem = {
      id: '33333333-3333-4333-8333-333333333333',
      sequence: '7',
      createdAt: '2026-11-17T10:00:00Z',
      kind: 'mention',
      serverId: 's1',
      channelId: 'c1',
    };
    const empty = { items: [], nextCursor: null, lookbackDays: 30 };
    const social = fakeSocial({
      history: {
        readMentions: vi.fn(async () => ({ ...empty, items: [mention] })),
        readDirect: vi.fn(async () => empty),
      },
    });
    const onOpen = vi.fn();
    const onClose = vi.fn();
    mount(
      <NotificationCentre
        social={social}
        onClose={onClose}
        onOpen={onOpen}
        serverNames={new Map([['s1', 'Ajedrez']])}
      />,
      social,
    );
    await user.click(
      await screen.findByRole('button', {
        name: /Te mencionaron en Ajedrez/,
      }),
    );
    expect(onOpen).toHaveBeenCalledWith({
      kind: 'channel',
      serverId: 's1',
      channelId: 'c1',
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('says so when there is nothing recent', async () => {
    const social = fakeSocial();
    mount(
      <NotificationCentre
        social={social}
        onClose={() => undefined}
        onOpen={() => undefined}
        serverNames={new Map()}
      />,
      social,
    );
    expect(
      await screen.findByText('No tenés notificaciones recientes.'),
    ).toBeInTheDocument();
  });
});
