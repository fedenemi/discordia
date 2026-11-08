import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { ModerationError } from './moderation';
import { useModerationReportSubmission } from './useModerationReportSubmission';
import { useModerationReports } from './useModerationReports';
import {
  adapterFixture,
  channelId,
  messageId,
  reportId,
  reportPage,
  reportRequestId,
  reportResult,
  serverId,
  session,
  userId,
} from './testFixtures';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.restoreAllMocks();
});

describe('moderation report submission', () => {
  it('requires and normalizes a reason before dispatch', async () => {
    const adapter = adapterFixture();
    const { result } = renderHook(() =>
      useModerationReportSubmission(serverId, adapter, () => reportRequestId),
    );
    act(() => result.current.select({ type: 'user', userId }, 'a Alex'));
    expect(result.current.validationError).toContain('motivo');
    await act(() => result.current.submit());
    expect(adapter.createReport).not.toHaveBeenCalled();
    act(() => result.current.setReason('\u0085 Report reason \u001F'));
    await act(() => result.current.submit());
    expect(adapter.createReport).toHaveBeenCalledWith(
      serverId,
      {
        requestId: reportRequestId,
        target: { type: 'user', userId },
        reason: 'Report reason',
      },
      expect.any(AbortSignal),
    );
    expect(result.current.notice).toContain('Reporte enviado');
  });

  it('freezes one message command after uncertainty and retries only explicitly', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.createReport!).mockRejectedValueOnce(
      new ModerationError('uncertain'),
    );
    const { result } = renderHook(() =>
      useModerationReportSubmission(serverId, adapter, () => reportRequestId),
    );
    act(() =>
      result.current.select(
        { type: 'message', channelId, messageId },
        'el mensaje de Alex',
      ),
    );
    act(() => result.current.setReason('Reason'));
    await act(() => result.current.submit());
    const first = vi.mocked(adapter.createReport!).mock.calls[0][1];
    expect(result.current.uncertain).toBe(true);
    act(() => result.current.setReason('Changed'));
    expect(result.current.reason).toBe('Reason');
    expect(adapter.createReport).toHaveBeenCalledTimes(1);
    await act(() => result.current.retry());
    expect(vi.mocked(adapter.createReport!).mock.calls[1][1]).toEqual(first);
  });

  it('presents duplicate feedback without treating it as uncertain', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.createReport!).mockRejectedValue(
      new ModerationError('report_already_pending'),
    );
    const { result } = renderHook(() =>
      useModerationReportSubmission(serverId, adapter, () => reportRequestId),
    );
    act(() => result.current.select({ type: 'user', userId }, 'a Alex'));
    act(() => result.current.setReason('Reason'));
    await act(() => result.current.submit());
    expect(result.current.duplicate).toBe(true);
    expect(result.current.uncertain).toBe(false);
    expect(result.current.error?.message).toContain('reporte pendiente');
  });
});

describe('moderation report inbox', () => {
  it('loads newest-first rows and enriches duplicate names by stable ID', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.names).mockResolvedValue(
      new Map([
        [session.identity.userId, 'Alex'],
        [userId, 'Alex'],
      ]),
    );
    const { result } = renderHook(() =>
      useModerationReports(serverId, adapter, true, true, vi.fn()),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.reports[0]).toMatchObject({
      reporterName: 'Alex',
      targetName: 'Alex',
      reporterUserId: session.identity.userId,
    });
  });

  it('retains confirmed rows as stale after a transient continuation failure', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.listReports!)
      .mockResolvedValueOnce({ ...reportPage, nextCursor: reportId })
      .mockRejectedValueOnce(new ModerationError('service_unavailable'));
    const { result } = renderHook(() =>
      useModerationReports(serverId, adapter, true, true, vi.fn()),
    );
    await waitFor(() => expect(result.current.nextCursor).toBe(reportId));
    await act(() => result.current.loadMore());
    expect(result.current.stale).toBe(true);
    expect(result.current.reports).toHaveLength(1);
    expect(result.current.nextCursor).toBe(reportId);
  });

  it('removes an exactly acknowledged review and never performs another moderation action', async () => {
    const adapter = adapterFixture();
    const { result } = renderHook(() =>
      useModerationReports(serverId, adapter, true, true, vi.fn()),
    );
    await waitFor(() => expect(result.current.reports).toHaveLength(1));
    act(() =>
      result.current.resolution.select(result.current.reports[0], 'reviewed'),
    );
    await act(() => result.current.resolution.submit());
    expect(adapter.resolveReport).toHaveBeenCalledWith(
      serverId,
      reportId,
      'reviewed',
      expect.any(AbortSignal),
    );
    expect(adapter.ban).not.toHaveBeenCalled();
    expect(adapter.applyMute).not.toHaveBeenCalled();
    expect(result.current.resolution.notice).toContain('revisado');
  });

  it('freezes an uncertain dismissal and replays only the same desired state', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.resolveReport!).mockRejectedValueOnce(
      new ModerationError('uncertain'),
    );
    const { result } = renderHook(() =>
      useModerationReports(serverId, adapter, true, true, vi.fn()),
    );
    await waitFor(() => expect(result.current.reports).toHaveLength(1));
    act(() =>
      result.current.resolution.select(result.current.reports[0], 'dismissed'),
    );
    await act(() => result.current.resolution.submit());
    expect(result.current.resolution.uncertain).toBe(true);
    expect(adapter.resolveReport).toHaveBeenCalledTimes(1);
    await act(() => result.current.resolution.retry());
    expect(vi.mocked(adapter.resolveReport!).mock.calls[1].slice(0, 3)).toEqual(
      [serverId, reportId, 'dismissed'],
    );
  });

  it('clears protected rows and refreshes navigation after permission loss', async () => {
    const adapter = adapterFixture();
    const refreshNavigation = vi.fn();
    const { result } = renderHook(() =>
      useModerationReports(serverId, adapter, true, true, refreshNavigation),
    );
    await waitFor(() => expect(result.current.reports).toHaveLength(1));
    vi.mocked(adapter.listReports!).mockRejectedValue(
      new ModerationError('forbidden'),
    );
    await act(() => result.current.refresh());
    expect(result.current.reports).toEqual([]);
    expect(refreshNavigation).toHaveBeenCalled();
  });

  it('rejects a malformed resolution acknowledgement as uncertain', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.resolveReport!).mockResolvedValue({
      ...reportResult(),
      reason: 'Different reason',
      status: 'reviewed',
      resolvedAt: '2026-11-08T13:00:00Z',
      resolvedByUserId: session.identity.userId,
    });
    const { result } = renderHook(() =>
      useModerationReports(serverId, adapter, true, true, vi.fn()),
    );
    await waitFor(() => expect(result.current.reports).toHaveLength(1));
    act(() =>
      result.current.resolution.select(result.current.reports[0], 'reviewed'),
    );
    await act(() => result.current.resolution.submit());
    expect(result.current.resolution.uncertain).toBe(true);
  });
});
