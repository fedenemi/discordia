/** Explicit isolated real-service acceptance. Credentials and bytes stay private. */
import { afterEach, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../auth/gatewaySessionClient';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from '../auth/activeSession';
import { createGatewayServersAdapter } from '../servers/gatewayServersAdapter';
import { createGatewayInvitationsAdapter } from '../invitations/gatewayInvitationsAdapter';
import {
  createGatewayInvitationRedemption,
  parseInvitationToken,
} from '../invitations/redeemInvitation';
import { createGatewayDirectAdapter } from '../directMessages/gateway';
import { createGatewayChannelMessagesAdapter } from './gatewayChannelMessagesAdapter';
import { createGatewayMessageAttachments } from './gatewayMessageAttachments';
import { MessageAttachmentUpload } from './attachmentUpload';
const base =
  process.env.ATTACHMENTS_GATEWAY_BASE_URL ?? 'http://127.0.0.1:18006';
const accounts: AuthenticatedSession[] = [];
const sockets: WebSocket[] = [];
const controller = new AbortController();
const signal = controller.signal;
function open(url: string, token: string) {
  const socket = new WebSocket(url, [
    'discordia.auth.v1',
    `discordia.jwt.${token}`,
  ]);
  sockets.push(socket);
  return socket;
}
function inbox(socket: WebSocket) {
  const frames: Record<string, unknown>[] = [];
  socket.addEventListener('message', (event) =>
    frames.push(JSON.parse(String(event.data))),
  );
  return async (type: string) => {
    await expect
      .poll(() => frames.some((frame) => frame.type === type), {
        timeout: 15_000,
      })
      .toBe(true);
    return frames.splice(
      frames.findIndex((frame) => frame.type === type),
      1,
    )[0];
  };
}
function files() {
  const png = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  // Exact PDF byte offsets avoid a test-only PDF dependency.
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const [index, object] of [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
  ].entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 4\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return [
    { filename: 'pixel.png', contentType: 'image/png' as const, bytes: png },
    {
      filename: 'notes.pdf',
      contentType: 'application/pdf' as const,
      bytes: new TextEncoder().encode(pdf),
    },
  ].map((file) => ({
    ...file,
    sha256: createHash('sha256').update(file.bytes).digest('hex'),
  }));
}
afterEach(async () => {
  controller.abort();
  sockets.forEach((socket) => socket.close());
  clearActiveSession();
  for (const account of accounts) {
    const response = await fetch(`${base}/api/v1/users/sessions/current`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${account.accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    expect(response.status).toBe(204);
  }
});
it('exchanges PNG/PDF in channels and DMs, replays safely and authorizes downloads', async () => {
  const client = createGatewaySessionClient({
    apiBaseUrl: base,
    refreshTokenDelivery: 'body',
  });
  for (let index = 0; index < 3; index++)
    accounts.push(
      await client.registerAccount({
        username: 'Attachment acceptance',
        email: `attachment-${randomUUID()}@example.com`,
        password: `Attachment-${randomUUID()}9A`,
      }),
    );
  const [sender, recipient, outsider] = accounts;
  setActiveSession(sender);
  const servers = createGatewayServersAdapter({
    apiBaseUrl: base,
    getAuthorization: () => {
      const active = getActiveSession();
      return (
        active && {
          accessToken: active.accessToken,
          userId: active.identity.userId,
        }
      );
    },
  });
  const server = await servers.create({
    name: 'Attachment acceptance',
    requestId: randomUUID(),
  });
  const channel = await servers.createChannel(server.id, {
    name: 'attachments',
    kind: 'text',
  });
  const invite = await createGatewayInvitationsAdapter({
    apiBaseUrl: base,
  }).create(server.id, { expiresAt: null, maxUses: 1 }, signal);
  setActiveSession(recipient);
  await createGatewayInvitationRedemption(base)(
    parseInvitationToken(invite.inviteUrl)!,
    signal,
  );
  const websocket = new URL('/ws', base);
  websocket.protocol = websocket.protocol === 'https:' ? 'wss:' : 'ws:';
  const receiving = open(websocket.toString(), recipient.accessToken);
  const receive = inbox(receiving);
  await receive('dm.ready.v1');
  receiving.send(JSON.stringify({ type: 'subscribe', channel_id: channel.id }));
  await receive('subscribed');
  setActiveSession(sender);
  const attachments = createGatewayMessageAttachments(base);
  const source = files();
  const channelUpload = new MessageAttachmentUpload(
    attachments,
    { channel_id: channel.id },
    '',
    source,
  );
  const input = await channelUpload.prepare(signal);
  const channels = createGatewayChannelMessagesAdapter(base, open);
  const connection = await channels.connect(
    { serverId: server.id, channelId: channel.id, signal },
    {
      onMessage: () => {},
      onStatus: () => {},
      onError: () => {},
    },
  );
  channelUpload.markSubmitted();
  const command = { ...input, serverId: server.id, channelId: channel.id };
  const saved = await connection.send(command);
  expect(saved.attachments?.length).toBe(2);
  expect((await receive('message_created')).message).toBeDefined();
  expect((await connection.send(command)).id === saved.id).toBe(true);
  const history = await channels.loadHistory({
    serverId: server.id,
    channelId: channel.id,
    signal,
  });
  expect(
    history.messages.filter((message) => message.id === saved.id).length,
  ).toBe(1);
  const direct = createGatewayDirectAdapter(base, open);
  let ready = false;
  const privateConnection = direct.connect(
    {
      ready: () => {
        ready = true;
      },
      row: () => {},
      recovery: () => {},
      error: () => {},
      closed: () => {},
    },
    signal,
  );
  await expect.poll(() => ready).toBe(true);
  const privateUpload = new MessageAttachmentUpload(
    attachments,
    { recipient_id: recipient.identity.userId },
    'Files',
    source,
  );
  const privateInput = await privateUpload.prepare(signal);
  const dm = {
    type: 'dm.send.v1' as const,
    recipient_id: recipient.identity.userId,
    client_message_id: privateInput.clientMessageId,
    content: privateInput.content,
    attachment_ids: privateInput.attachmentIds,
  };
  privateUpload.markSubmitted();
  const privateSaved = await privateConnection.command(dm);
  expect((await receive('dm.message_created.v1')).message).toBeDefined();
  expect((await privateConnection.command(dm)).id === privateSaved.id).toBe(
    true,
  );
  setActiveSession(recipient);
  const privateHistory = await direct.history(
    privateSaved.conversation_id,
    signal,
  );
  expect(
    privateHistory.items.filter((message) => message.id === privateSaved.id)
      .length,
  ).toBe(1);
  for (const message of [saved, privateSaved])
    for (const [index, reference] of (message.attachments ?? []).entries()) {
      const bytes = await attachments.download(reference, signal);
      expect(
        createHash('sha256').update(bytes).digest('hex') ===
          source[index].sha256,
      ).toBe(true);
    }
  setActiveSession(outsider);
  await expect(
    attachments.download(saved.attachments![0], signal),
  ).rejects.toMatchObject({ code: 'not_found' });
  await expect(
    attachments.download(privateSaved.attachments![0], signal),
  ).rejects.toMatchObject({ code: 'not_found' });
}, 90_000);
