import type { ReactNode } from 'react';
import { LiveGatewayProvider } from '@discordia/shared';
import { fakeLiveGateway } from '../../../../../packages/shared/src/live/liveGateway.test-support';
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
  formatModerationAuditTime,
  ModerationError,
  setActiveSession,
} from '@discordia/shared';
import {
  adapterFixture,
  auditEntry,
  serverId,
  session,
} from '../../../../../packages/shared/src/moderation/testFixtures';
import { ModerationPanel } from './ModerationPanel';

const cursor = 'abcdefghijklmnopqrstuv';
const messageEntry = {
  ...auditEntry,
  id: '99999999-9999-4999-8999-999999999999',
  action: 'message_deleted_by_moderator' as const,
  occurredAt: '2026-10-30T12:00:00Z',
  channelId: '77777777-7777-4777-8777-777777777777',
  messageId: '88888888-8888-4888-8888-888888888888',
};
const refreshNavigation = vi.fn();

beforeEach(() => {
  setActiveSession(session);
  refreshNavigation.mockReset();
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});

/** A session socket the test can use to announce a change or ask for a re-read. */
let live = fakeLiveGateway();
function LiveWrapper({ children }: { children: ReactNode }) {
  return (
    <LiveGatewayProvider gateway={live.gateway}>{children}</LiveGatewayProvider>
  );
}

function openAudit(adapter = adapterFixture()) {
  render(
    <ModerationPanel
      serverId={serverId}
      adapter={adapter}
      enabled
      refreshNavigation={refreshNavigation}
    />,
    { wrapper: LiveWrapper },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Moderación' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Registro de auditoría' }),
  );
  return adapter;
}

describe('Web moderation audit', () => {
  it('renders authoritative facts with keyboard-native controls and ID fallbacks', async () => {
    openAudit();
    expect(await screen.findByText('Usuario baneado')).toBeTruthy();
    const timestamp = document.querySelector(
      `time[datetime="${auditEntry.occurredAt}"]`,
    );
    expect(timestamp?.textContent).toBe(
      formatModerationAuditTime(auditEntry.occurredAt),
    );
    expect(screen.getByText(auditEntry.actorUserId)).toBeTruthy();
    expect(screen.getByText('Alex')).toBeTruthy();
    expect(screen.getByText(auditEntry.targetUserId)).toBeTruthy();
    // A healthy log offers no retry; it follows moderation events.
    expect(
      screen.queryByRole('button', { name: 'Reintentar registro' }),
    ).toBeNull();
  });

  it('loads explicit continuation and exposes content-free message identifiers', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.listAudit)
      .mockResolvedValueOnce({
        serverId,
        entries: [auditEntry],
        nextCursor: cursor,
      })
      .mockResolvedValueOnce({
        serverId,
        entries: [messageEntry],
        nextCursor: null,
      });
    openAudit(adapter);
    const more = await screen.findByRole('button', {
      name: 'Cargar más acciones',
    });
    fireEvent.click(more);
    expect(
      await screen.findByText('Mensaje eliminado por moderación'),
    ).toBeTruthy();
    expect(screen.getByText(messageEntry.channelId)).toBeTruthy();
    expect(screen.getByText(messageEntry.messageId)).toBeTruthy();
    expect(adapter.listAudit).toHaveBeenNthCalledWith(
      2,
      serverId,
      cursor,
      expect.any(AbortSignal),
    );
  });

  it('clears rows and announces denial without retaining protected data', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.listAudit)
      .mockResolvedValueOnce({
        serverId,
        entries: [auditEntry],
        nextCursor: null,
      })
      .mockRejectedValueOnce(new ModerationError('forbidden'));
    openAudit(adapter);
    await screen.findByText('Usuario baneado');
    act(() => live.resync());
    await screen.findByRole('alert');
    await waitFor(() =>
      expect(screen.queryByText('Usuario baneado')).toBeNull(),
    );
    expect(refreshNavigation).toHaveBeenCalled();
  });
});
