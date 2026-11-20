import {
  clearActiveSession,
  setActiveSession,
  type PlatformSnapshot,
} from '@discordia/shared';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { user } from '../../test/user';
import { StatusBanner } from './StatusBanner';

const services: PlatformSnapshot['services'] = [
  { id: 'gateway', name: 'Gateway' },
  { id: 'users', name: 'Usuarios' },
  { id: 'servers', name: 'Servidores' },
  { id: 'communications', name: 'Mensajería' },
  { id: 'notifications', name: 'Notificaciones' },
];

const degraded: PlatformSnapshot = {
  status: 'degraded',
  active_count: 2,
  next_cursor: null,
  services,
  incidents: [
    {
      id: '11111111-1111-1111-1111-111111111111',
      title: 'Mensajes demorados',
      description: 'Los mensajes pueden tardar en llegar.',
      kind: 'degraded',
      services: ['communications'],
      created_at: '2026-11-17T10:00:00Z',
      resolved_at: null,
    },
  ],
};

function signIn() {
  act(() =>
    setActiveSession({
      accessToken: 'a.b.c',
      tokenType: 'Bearer',
      accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
      sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      identity: { userId: 'user-1', sessionId: 'session-1', isStaff: false },
    }),
  );
}

afterEach(() => act(() => clearActiveSession()));

describe('StatusBanner', () => {
  it('summarises active incidents and expands their detail', async () => {
    render(<StatusBanner reader={vi.fn(async () => degraded)} />);
    signIn();

    const bar = await screen.findByRole('button', {
      name: /Servicio degradado: Mensajes demorados \(\+1 más\)/,
    });
    expect(bar).toHaveAttribute('aria-expanded', 'false');
    await user.click(bar);
    expect(
      screen.getByText('Los mensajes pueden tardar en llegar.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Mensajería/)).toBeInTheDocument();
  });

  it('renders nothing when operational or unreadable', async () => {
    const operational: PlatformSnapshot = {
      ...degraded,
      status: 'operational',
      active_count: 0,
      incidents: [],
    };
    const reader = vi
      .fn()
      .mockResolvedValueOnce(operational)
      .mockRejectedValue(new Error('platform_status_unavailable'));
    const { container } = render(<StatusBanner reader={reader} />);
    signIn();
    await act(async () => {
      await Promise.resolve();
    });
    expect(reader).toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });
});
