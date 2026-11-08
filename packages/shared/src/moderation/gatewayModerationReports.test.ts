import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayModerationAdapter } from './gatewayModerationAdapter';
import {
  channelId,
  messageId,
  reportId,
  reportRequestId,
  serverId,
  session,
  userId,
} from './testFixtures';

const fetcher = vi.fn<typeof fetch>();
const adapter = () =>
  createGatewayModerationAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: fetcher,
  });
const signal = () => new AbortController().signal;

function wireReport(
  target: Record<string, unknown> = { type: 'user', user_id: userId },
) {
  return {
    id: reportId,
    server_id: serverId,
    reporter_user_id: session.identity.userId,
    request_id: reportRequestId,
    target,
    reason: 'Repeated harassment',
    status: 'pending',
    created_at: '2026-11-08T12:00:00Z',
    resolved_at: null,
    resolved_by_user_id: null,
  };
}

beforeEach(() => {
  fetcher.mockReset();
  setActiveSession(session);
});
afterEach(() => clearActiveSession());

describe('moderation reports Gateway boundary', () => {
  it('creates an exact user report without client authority claims', async () => {
    fetcher.mockResolvedValue(Response.json(wireReport(), { status: 201 }));
    const result = await adapter().createReport!(
      serverId,
      {
        requestId: reportRequestId,
        target: { type: 'user', userId },
        reason: 'Repeated harassment',
      },
      signal(),
    );
    expect(result.target).toEqual({ type: 'user', userId });
    expect(JSON.parse(fetcher.mock.calls[0][1]?.body as string)).toEqual({
      request_id: reportRequestId,
      target: { type: 'user', user_id: userId },
      reason: 'Repeated harassment',
    });
    expect(fetcher.mock.calls[0][1]).toEqual(
      expect.objectContaining({ method: 'POST', cache: 'no-store' }),
    );
  });

  it('accepts stable message metadata while sending only target identifiers', async () => {
    const target = {
      type: 'message',
      channel_id: channelId,
      message_id: messageId,
      author_user_id: userId,
      message_created_at: '2026-11-07T12:00:00Z',
    };
    fetcher.mockResolvedValue(
      Response.json(wireReport(target), { status: 201 }),
    );
    const result = await adapter().createReport!(
      serverId,
      {
        requestId: reportRequestId,
        target: { type: 'message', channelId, messageId },
        reason: 'Repeated harassment',
      },
      signal(),
    );
    expect(result.target).toMatchObject({
      type: 'message',
      channelId,
      messageId,
      authorUserId: userId,
    });
    expect(JSON.parse(fetcher.mock.calls[0][1]?.body as string).target).toEqual(
      {
        type: 'message',
        channel_id: channelId,
        message_id: messageId,
      },
    );
  });

  it('parses only exact newest-first pending pages and opaque UUID cursors', async () => {
    const older = {
      ...wireReport(),
      id: '99999999-9999-4999-8999-999999999999',
      request_id: '88888888-8888-4888-8888-888888888888',
      created_at: '2026-11-08T11:00:00Z',
    };
    fetcher.mockResolvedValue(
      Response.json({
        server_id: serverId,
        reports: [wireReport(), older],
        next_cursor: reportId,
      }),
    );
    const page = await adapter().listReports!(serverId, null, signal());
    expect(page.reports.map((report) => report.id)).toEqual([
      reportId,
      older.id,
    ]);
    expect(page.nextCursor).toBe(reportId);

    fetcher.mockResolvedValue(
      Response.json({
        server_id: serverId,
        reports: [older, wireReport()],
        next_cursor: null,
      }),
    );
    await expect(
      adapter().listReports!(serverId, null, signal()),
    ).rejects.toMatchObject({ code: 'service_unavailable' });
  });

  it.each([
    ['report_already_pending', 'report_already_pending'],
    ['report_request_conflict', 'report_request_conflict'],
  ])(
    'maps the known duplicate outcome %s without replay',
    async (detail, code) => {
      fetcher.mockResolvedValue(Response.json({ detail }, { status: 409 }));
      await expect(
        adapter().createReport!(
          serverId,
          {
            requestId: reportRequestId,
            target: { type: 'user', userId },
            reason: 'Repeated harassment',
          },
          signal(),
        ),
      ).rejects.toMatchObject({ code });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it('resolves one retained report and rejects malformed or foreign acknowledgements', async () => {
    const resolved = {
      ...wireReport(),
      status: 'reviewed',
      resolved_at: '2026-11-08T13:00:00Z',
      resolved_by_user_id: session.identity.userId,
    };
    fetcher.mockResolvedValueOnce(Response.json(resolved));
    await expect(
      adapter().resolveReport!(serverId, reportId, 'reviewed', signal()),
    ).resolves.toMatchObject({ id: reportId, status: 'reviewed' });
    expect(fetcher.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 'reviewed' }),
      }),
    );
    fetcher.mockResolvedValueOnce(
      Response.json({ ...resolved, private: 'no' }),
    );
    await expect(
      adapter().resolveReport!(serverId, reportId, 'reviewed', signal()),
    ).rejects.toMatchObject({ code: 'service_unavailable' });
  });
});
