import { testRolesAdapter } from '../../test/rolesAdapter';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
  mockServersAdapter,
  type VoicePresenceWatch,
} from '@discordia/shared';
import { ServerDetails } from './ServerViews';

beforeEach(() =>
  setAuthenticatedUser({ email: 'ana@example.test', displayName: 'Ana' }),
);
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('voice presence in Web channel navigation', () => {
  it('shows names beneath their channel, replaces lists on switch, and cleans up on exit', async () => {
    const watches: VoicePresenceWatch[] = [];
    const presence = {
      watch: vi.fn((input: VoicePresenceWatch) => {
        watches.push(input);
      }),
    };
    const server = {
      id: 'server',
      name: 'Comunidad',
      channels: [
        { id: 'one', name: 'Sala uno', kind: 'voice' as const },
        { id: 'two', name: 'Sala dos', kind: 'voice' as const },
      ],
    };
    const adapter = {
      ...mockServersAdapter,
      open: vi.fn().mockResolvedValue(server),
    };
    const view = render(
      <ServerDetails
        rolesAdapter={testRolesAdapter}
        id="server"
        adapter={adapter}
        back={vi.fn()}
        openChannel={vi.fn()}
        voicePresenceAdapter={presence}
      />,
    );
    await waitFor(() => expect(watches).toHaveLength(1));
    expect(
      screen.queryByRole('list', { name: 'Participantes en voz' }),
    ).toBeNull();
    const participant = {
      participant_id: 'temporary',
      user_id: 'user',
      displayName: 'Bruno',
      muted: true,
    };
    act(() =>
      watches[0].onChannel('one', {
        status: 'ready',
        participants: [participant],
      }),
    );
    expect(
      screen
        .getByRole('listitem', { name: 'Bruno, Micrófono silenciado' })
        .closest('.voice-presence')?.parentElement?.textContent,
    ).toContain('Sala uno');
    act(() => {
      watches[0].onChannel('one', { status: 'ready', participants: [] });
      watches[0].onChannel('two', {
        status: 'ready',
        participants: [participant],
      });
    });
    expect(
      screen.getAllByRole('list', { name: 'Participantes en voz' }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole('listitem', { name: 'Bruno, Micrófono silenciado' }),
    ).toHaveLength(1);
    expect(
      screen
        .getByRole('listitem', { name: 'Bruno, Micrófono silenciado' })
        .closest('.voice-presence')?.parentElement?.textContent,
    ).toContain('Sala dos');
    act(() =>
      watches[0].onChannel('two', { status: 'unavailable', participants: [] }),
    );
    expect(
      screen.queryByRole('listitem', { name: 'Bruno, Micrófono silenciado' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Reintentar participantes' }),
    ).toBeNull();
    expect(watches).toHaveLength(1);
    view.unmount();
    expect(watches[0].signal.aborted).toBe(true);
  });

  it('keeps text channels available while voice uses 50-channel groups', async () => {
    const watches: VoicePresenceWatch[] = [];
    const channels = Array.from({ length: 51 }, (_, index) => ({
      id: `voice-${index}`,
      name: `Voz ${index}`,
      kind: 'voice' as const,
    }));
    const adapter = {
      ...mockServersAdapter,
      open: vi.fn().mockResolvedValue({
        id: 'server',
        name: 'Comunidad',
        ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        channels: [{ id: 'text', name: 'Chat', kind: 'text' }, ...channels],
      }),
    };
    render(
      <ServerDetails
        rolesAdapter={testRolesAdapter}
        id="server"
        adapter={adapter}
        back={vi.fn()}
        openChannel={vi.fn()}
        voicePresenceAdapter={{
          watch: (input) => {
            watches.push(input);
          },
        }}
      />,
    );
    await waitFor(() => expect(watches).toHaveLength(1));
    expect(watches[0].channelIds).toHaveLength(50);
    expect(
      screen.queryByRole('button', { name: 'Abrir canal de voz Voz 50' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Siguientes' }));
    expect(watches[1].channelIds).toEqual(['voice-50']);
    expect(
      screen.getByRole('button', { name: 'Abrir canal Chat' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Abrir canal de voz Voz 50' }),
    ).toBeInTheDocument();
  });
});
