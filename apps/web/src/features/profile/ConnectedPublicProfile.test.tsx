import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import { session } from '../../../../../scripts/memberRolesPanel.fixtures';
import {
  PublicProfileProvider,
  PublicProfileTrigger,
} from './ConnectedPublicProfile';
import { DirectMessages } from '../directMessages/DirectMessages';
import {
  directProfileFixture,
  publicReaderFixture,
  publicTarget,
} from '../../../../../packages/shared/src/profile/publicProfile.test-support';

const target = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const reader = () => ({
  readProfile: vi.fn().mockResolvedValue({
    userId: target,
    displayName: 'Ada',
    avatarUrl: null,
    description: 'Public biography',
  }),
  readMutualServers: vi
    .fn()
    .mockResolvedValue({ servers: [], nextCursor: null }),
});
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('opens the exact account from a profile trigger and retires visible data at logout', async () => {
  const adapter = reader();
  render(
    <PublicProfileProvider adapter={adapter}>
      <PublicProfileTrigger userId={target} label="Ver perfil de Ada">
        Ada
      </PublicProfileTrigger>
    </PublicProfileProvider>,
  );
  const trigger = screen.getByRole('button', { name: 'Ver perfil de Ada' });
  fireEvent.click(trigger);
  await screen.findByRole('heading', { name: 'Ada' });
  expect(adapter.readProfile.mock.calls[0][0]).toBe(target);
  expect(adapter.readMutualServers.mock.calls[0][0]).toBe(target);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  act(clearActiveSession);
  expect(screen.queryByText('Public biography')).not.toBeInTheDocument();
});

it('closes through the maintained dialog lifecycle without leaving profile metadata', async () => {
  const adapter = reader();
  render(
    <PublicProfileProvider adapter={adapter}>
      <PublicProfileTrigger userId={target} label="Ver perfil de Ada">
        Ada
      </PublicProfileTrigger>
    </PublicProfileProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Ver perfil de Ada' }));
  await screen.findByRole('heading', { name: 'Ada' });
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar perfil' }));
  await waitFor(() =>
    expect(screen.queryByText('Public biography')).not.toBeInTheDocument(),
  );
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Ver perfil de Ada' }),
    ).toBeInTheDocument(),
  );
});

it('the real selected-DM header opens its account rather than a conversation or session identifier', async () => {
  const adapter = publicReaderFixture();
  render(
    <PublicProfileProvider adapter={adapter}>
      <DirectMessages model={directProfileFixture()} />
    </PublicProfileProvider>,
  );
  fireEvent.click(screen.getAllByRole('button', { name: /^Ver perfil/ })[0]);
  await screen.findByText('Public biography');
  expect(adapter.readProfile.mock.calls[0][0]).toBe(publicTarget);
});
