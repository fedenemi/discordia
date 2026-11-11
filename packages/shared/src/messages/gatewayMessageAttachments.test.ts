import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession } from '../auth/activeSession';
import { login, peer, deferred } from '../directMessages/fixtures.test-support';
import { createGatewayMessageAttachments } from './gatewayMessageAttachments';
import {
  attachment,
  attachmentFile,
  attachmentId,
} from './attachments.test-support';
const reservation = {
  ...attachment,
  url: undefined,
  sha256: attachmentFile.sha256,
  client_message_id: attachmentId(10),
  recipient_id: peer,
};
const signal = () => new AbortController().signal;
beforeEach(() => login());
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});
describe('Gateway private attachment operations', () => {
  it('reserves, uploads raw bytes, downloads and cancels through the authenticated Gateway', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(attachment, { status: 201 }))
      .mockResolvedValueOnce(Response.json(attachment))
      .mockResolvedValueOnce(
        new Response(Uint8Array.from(attachmentFile.bytes), {
          headers: { 'Content-Type': attachment.content_type },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = createGatewayMessageAttachments(
      'https://gateway.test',
      fetcher,
    );
    expect(await client.reserve(reservation, signal())).toEqual(attachment);
    await client.upload(attachment, attachmentFile.bytes, signal());
    expect(await client.download(attachment, signal())).toEqual(
      attachmentFile.bytes,
    );
    await client.cancel(attachment.id, signal());
    expect(fetcher.mock.calls.map(([, options]) => options?.method)).toEqual([
      'POST',
      'PUT',
      'GET',
      'DELETE',
    ]);
    for (const [url, options] of fetcher.mock.calls) {
      expect(String(url)).toMatch(
        /^https:\/\/gateway.test\/api\/v1\/messages\/attachments/,
      );
      expect(options).toMatchObject({
        cache: 'no-store',
        redirect: 'error',
        headers: { Authorization: 'Bearer test-access' },
      });
    }
    const uploaded = fetcher.mock.calls[1][1]!;
    expect(new Uint8Array(uploaded.body as ArrayBuffer)).toEqual(
      attachmentFile.bytes,
    );
    expect(uploaded.headers).toMatchObject({
      'Content-Type': 'application/pdf',
    });
    expect(fetcher.mock.calls[0][1]?.body).toBe(JSON.stringify(reservation));
  });
  it.each([
    [401, 'session'],
    [404, 'not_found'],
    [413, 'too_large'],
    [422, 'invalid'],
    [503, 'unavailable'],
    [408, 'unavailable'],
  ])(
    'maps HTTP %i to safe %s errors without leaking backend details',
    async (status, code) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response('private provider failure', { status: Number(status) }),
        );
      const client = createGatewayMessageAttachments(
        'https://gateway.test',
        fetcher,
      );
      await expect(client.reserve(reservation, signal())).rejects.toMatchObject(
        { code },
      );
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );
  it('rejects foreign paths, invalid reservations and altered metadata', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ ...attachment, size: 4 }, { status: 201 }),
      );
    const client = createGatewayMessageAttachments(
      'https://gateway.test',
      fetcher,
    );
    expect(() =>
      client.download(
        { ...attachment, url: 'https://evil.test/private' },
        signal(),
      ),
    ).toThrow();
    await expect(
      client.reserve(
        { ...reservation, channel_id: attachmentId(2) } as never,
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      client.upload(attachment, new Uint8Array(), signal()),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(client.reserve(reservation, signal())).rejects.toMatchObject({
      code: 'unavailable',
    });
  });
  it('rejects download type/length mismatches and late results from a replaced login', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response('abc', { headers: { 'Content-Type': 'text/html' } }),
      )
      .mockResolvedValueOnce(
        new Response('abcdef', {
          headers: { 'Content-Type': attachment.content_type },
        }),
      );
    const client = createGatewayMessageAttachments(
      'https://gateway.test',
      fetcher,
    );
    await expect(client.download(attachment, signal())).rejects.toMatchObject({
      code: 'unavailable',
    });
    await expect(client.download(attachment, signal())).rejects.toMatchObject({
      code: 'unavailable',
    });
    const response = deferred<Response>();
    fetcher.mockReturnValueOnce(response.promise);
    const pending = client.reserve(reservation, signal());
    login(attachmentId(99));
    response.resolve(Response.json(attachment, { status: 201 }));
    await expect(pending).rejects.toMatchObject({ code: 'session' });
  });
  it('bounds response body reads and honors cancellation even when fetch ignores abort', async () => {
    vi.useFakeTimers();
    const response = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(response.promise);
    const client = createGatewayMessageAttachments(
      'https://gateway.test',
      fetcher,
    );
    const controller = new AbortController();
    const pending = client.reserve(reservation, controller.signal);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    response.resolve(Response.json(attachment, { status: 201 }));
    await expect(pending).rejects.toMatchObject({ code: 'unavailable' });
    controller.abort();
    await expect(
      client.reserve(reservation, controller.signal),
    ).rejects.toMatchObject({ code: 'cancelled' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
