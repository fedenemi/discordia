import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { ModerationError } from './moderation';
import type {
  ModerationAuditEntry,
  ModerationAuditPage,
} from './moderationAudit';
import {
  adapterFixture,
  auditEntry,
  auditPage,
  deferred,
  serverId,
  session,
  userId,
} from './testFixtures';
import { useModerationAudit } from './useModerationAudit';

const cursor = 'abcdefghijklmnopqrstuv';
const secondTarget = '66666666-6666-4666-8666-666666666666';
const secondEntry: ModerationAuditEntry = {
  ...auditEntry,
  id: '99999999-9999-4999-8999-999999999999',
  action: 'member_mute_revoked',
  targetUserId: secondTarget,
  occurredAt: '2026-10-30T12:00:00Z',
};
const pageWith = (
  entries: readonly ModerationAuditEntry[],
  nextCursor: string | null,
): ModerationAuditPage => ({ serverId, entries, nextCursor });

beforeEach(() => setActiveSession(session));
afterEach(() => clearActiveSession());

function setup(adapter = adapterFixture(), enabled = true, visible = true) {
  const refreshNavigation = vi.fn();
  const rendered = renderHook(
    ({ id, open }) =>
      useModerationAudit(id, adapter, enabled, open, refreshNavigation),
    { initialProps: { id: serverId, open: visible } },
  );
  return { ...rendered, adapter, refreshNavigation };
}

describe('moderation audit catalog', () => {
  it('loads newest-first facts and decorates identities without replacing IDs', async () => {
    const { result, adapter } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.entries).toEqual([
      { ...auditEntry, actorName: undefined, targetName: 'Alex' },
    ]);
    expect(adapter.names).toHaveBeenCalledWith(
      [auditEntry.actorUserId, auditEntry.targetUserId],
      expect.any(AbortSignal),
    );
  });

  it('appends one page and prevents duplicate requests while it is pending', async () => {
    const adapter = adapterFixture();
    const continuation = deferred<ModerationAuditPage>();
    vi.mocked(adapter.listAudit)
      .mockResolvedValueOnce(pageWith([auditEntry], cursor))
      .mockReturnValueOnce(continuation.promise);
    const { result } = setup(adapter);
    await waitFor(() => expect(result.current.nextCursor).toBe(cursor));
    act(() => {
      void result.current.loadMore();
      void result.current.loadMore();
    });
    expect(adapter.listAudit).toHaveBeenCalledTimes(2);
    await act(async () => continuation.resolve(pageWith([secondEntry], null)));
    await waitFor(() => expect(result.current.entries).toHaveLength(2));
    expect(result.current.entries.map((entry) => entry.id)).toEqual([
      auditEntry.id,
      secondEntry.id,
    ]);
  });

  it('drops incoherent duplicate or cursor-cycle pagination', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.listAudit)
      .mockResolvedValueOnce(pageWith([auditEntry], cursor))
      .mockResolvedValueOnce(pageWith([auditEntry], cursor));
    const { result } = setup(adapter);
    await waitFor(() => expect(result.current.nextCursor).toBe(cursor));
    await act(async () => result.current.loadMore());
    await waitFor(() =>
      expect(result.current.error?.code).toBe('invalid_cursor'),
    );
    expect(result.current.entries).toEqual([]);
    expect(result.current.nextCursor).toBeNull();
  });

  it('retains confirmed rows as stale and disables continuation until refresh', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.listAudit)
      .mockResolvedValueOnce(pageWith([auditEntry], cursor))
      .mockRejectedValueOnce(new ModerationError('service_unavailable'))
      .mockResolvedValueOnce(auditPage);
    const { result } = setup(adapter);
    await waitFor(() => expect(result.current.nextCursor).toBe(cursor));
    await act(async () => result.current.loadMore());
    await waitFor(() => expect(result.current.stale).toBe(true));
    expect(result.current.entries).toHaveLength(1);
    await act(async () => result.current.loadMore());
    expect(adapter.listAudit).toHaveBeenCalledTimes(2);
    await act(async () => result.current.refresh());
    await waitFor(() => expect(result.current.stale).toBe(false));
  });

  it('keeps stable ID fallbacks for missing and duplicate profile names', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.listAudit).mockResolvedValue(
      pageWith([auditEntry, secondEntry], null),
    );
    vi.mocked(adapter.names).mockResolvedValue(
      new Map([
        [auditEntry.actorUserId, 'Same name'],
        [userId, 'Same name'],
      ]),
    );
    const { result } = setup(adapter);
    await waitFor(() => expect(result.current.entries).toHaveLength(2));
    expect(result.current.entries[0]).toMatchObject({
      actorName: 'Same name',
      targetName: 'Same name',
    });
    expect(result.current.entries[1]).toMatchObject({
      actorUserId: auditEntry.actorUserId,
      targetUserId: secondTarget,
      actorName: 'Same name',
      targetName: undefined,
    });
    expect(result.current.namesError).toBe(false);
  });

  it('keeps facts visible when names fail and retries enrichment separately', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.names)
      .mockRejectedValueOnce(new Error('private provider failure'))
      .mockResolvedValueOnce(new Map([[userId, 'Recovered name']]));
    const { result } = setup(adapter);
    await waitFor(() => expect(result.current.namesError).toBe(true));
    expect(result.current.entries).toHaveLength(1);
    await act(async () => result.current.retryNames());
    await waitFor(() => expect(result.current.namesError).toBe(false));
    expect(result.current.entries[0].targetName).toBe('Recovered name');
    expect(adapter.listAudit).toHaveBeenCalledTimes(1);
  });

  it('clears protected rows and refreshes navigation after authorization loss', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.listAudit)
      .mockResolvedValueOnce(auditPage)
      .mockRejectedValueOnce(new ModerationError('forbidden'));
    const { result, refreshNavigation } = setup(adapter);
    await waitFor(() => expect(result.current.entries).toHaveLength(1));
    await act(async () => result.current.refresh());
    await waitFor(() => expect(result.current.error?.code).toBe('forbidden'));
    expect(result.current.entries).toEqual([]);
    expect(refreshNavigation).toHaveBeenCalledOnce();
  });

  it('retires late reads on server or logical-login replacement', async () => {
    const adapter = adapterFixture();
    const pending = deferred<ModerationAuditPage>();
    vi.mocked(adapter.listAudit).mockReturnValueOnce(pending.promise);
    const { result, rerender } = setup(adapter);
    rerender({
      id: '77777777-7777-4777-8777-777777777777',
      open: false,
    });
    await act(async () => pending.resolve(auditPage));
    expect(result.current.entries).toEqual([]);

    const replacementRead = deferred<ModerationAuditPage>();
    vi.mocked(adapter.listAudit).mockReturnValueOnce(replacementRead.promise);
    rerender({
      id: '77777777-7777-4777-8777-777777777777',
      open: true,
    });
    const replacement = {
      ...session,
      identity: {
        ...session.identity,
        sessionId: '88888888-8888-4888-8888-888888888888',
      },
    };
    rerender({
      id: '77777777-7777-4777-8777-777777777777',
      open: false,
    });
    act(() => setActiveSession(replacement));
    await act(async () => replacementRead.resolve(auditPage));
    expect(result.current.entries).toEqual([]);
  });

  it('does not read or retain audit data while presentation is disabled', () => {
    const { result, adapter } = setup(adapterFixture(), false);
    expect(adapter.listAudit).not.toHaveBeenCalled();
    expect(result.current.entries).toEqual([]);
  });
});
