import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createGatewaySessionClient,
  createGatewayVoicePresenceAdapter,
  setActiveSession,
  clearActiveSession,
  type AuthenticatedSession,
  type VoiceChannelPresence,
} from '../packages/shared/src/index';
import { createWebVoicePresenceAdapter } from '../apps/web/src/core/webVoicePresenceAdapter';

// ws is already installed by the workspace test runtime. This probe uses its
// header-capable constructor as a native transport surrogate, not as Android evidence.
const NativeSocket = createRequire(import.meta.url)('ws');
const base = process.env.DISCORDIA_VOICE_PRESENCE_TEST_URL;
const stateDirectory = process.env.DISCORDIA_VOICE_PRESENCE_STATE_DIR;
const password = 'Presence-test-password-123';
type Server = { id: string };
type Channel = { id: string; kind: 'text' | 'voice' };

/** Both processes must own a recipient queue; merely starting replicas proves less. */
function assertDistributedObservers(channelId: string) {
  const project = process.env.DISCORDIA_VOICE_PRESENCE_PROJECT;
  if (!project || !/^discordia-presence-\d+$/.test(project))
    throw new Error('Missing isolated project');
  const bindings = execFileSync(
    'docker',
    [
      'exec',
      `${project}-rabbitmq-test-1`,
      'rabbitmqctl',
      '-q',
      'list_bindings',
      'source_name',
      'routing_key',
    ],
    { encoding: 'utf8' },
  );
  const copies = bindings.split('\n').filter((line) => {
    const [exchange, key] = line.trim().split(/\s+/);
    return (
      exchange === 'discordia.realtime.test' && key === `voice.${channelId}`
    );
  });
  expect(copies).toHaveLength(2);
}

async function api<T>(
  method: string,
  path: string,
  payload: unknown,
  session: AuthenticatedSession,
  status = 200,
): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  expect(response.status, `${method} ${path}`).toBe(status);
  return response.status === 204
    ? (undefined as T)
    : ((await response.json()) as T);
}

async function waitFor(check: () => boolean, timeout = 20_000) {
  const until = Date.now() + timeout;
  while (!check()) {
    if (Date.now() >= until) throw new Error('Presence assertion timed out');
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

async function waitForUi(name: string) {
  const until = Date.now() + 120_000;
  while (Date.now() < until) {
    try {
      await access(join(stateDirectory!, name));
      return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Browser acceptance stage timed out');
}

function peerSocket(session: AuthenticatedSession) {
  const socket = new NativeSocket(`${base?.replace('http', 'ws')}/ws`, [], {
    headers: { Authorization: `Bearer ${session.accessToken}` },
  });
  const events: Record<string, unknown>[] = [];
  socket.addEventListener('message', (message: MessageEvent) =>
    events.push(JSON.parse(message.data)),
  );
  const command = (type: string, fields: Record<string, unknown>) =>
    socket.send(JSON.stringify({ type, request_id: randomUUID(), ...fields }));
  return { socket, events, command };
}

describe.skipIf(!base)('real Gateway voice-presence clients', () => {
  it(
    'maps names through both handshake transports, handles switch, disconnect, denial, and fresh watches',
    async () => {
      expect(new URL(base!).hostname).toBe('127.0.0.1');
      const client = createGatewaySessionClient({
        apiBaseUrl: base!,
        refreshTokenDelivery: 'body',
      });
      const owner = await client.registerAccount({
        username: 'Bruno',
        email: `peer-${randomUUID()}@example.com`,
        password,
      });
      const observerEmail = `observer-${randomUUID()}@example.com`;
      const observer = await client.registerAccount({
        username: 'Ana',
        email: observerEmail,
        password,
      });
      const outsider = await client.registerAccount({
        username: 'Eva',
        email: `outsider-${randomUUID()}@example.com`,
        password,
      });
      const created = await api<{ server: Server; channels: Channel[] }>(
        'POST',
        '/api/v1/servers',
        { name: 'Presence acceptance', request_id: randomUUID() },
        owner,
        201,
      );
      const serverId = created.server.id;
      const voiceId = created.channels.find(
        (channel) => channel.kind === 'voice',
      )!.id;
      const destination = await api<Channel>(
        'POST',
        `/api/v1/servers/${serverId}/channels`,
        { name: 'Second room', kind: 'voice' },
        owner,
        201,
      );
      const invitation = await api<{ invite_url: string }>(
        'POST',
        `/api/v1/servers/${serverId}/invitations`,
        {},
        owner,
        201,
      );
      const token = new URLSearchParams(
        new URL(invitation.invite_url).hash.slice(1),
      ).get('token');
      await api(
        'POST',
        '/api/v1/servers/invitations/redeem',
        { token },
        observer,
        201,
      );
      setActiveSession(observer);
      const web = createWebVoicePresenceAdapter(base!);
      const native = createGatewayVoicePresenceAdapter(
        base!,
        (url, accessToken) =>
          new NativeSocket(url, [], {
            headers: { Authorization: `Bearer ${accessToken}` },
          }),
        randomUUID,
      );
      const states = [
        new Map<string, VoiceChannelPresence>(),
        new Map<string, VoiceChannelPresence>(),
      ];
      const controllers = [new AbortController(), new AbortController()];
      const watch = (index: number) =>
        [web, native][index].watch({
          serverId,
          channelIds: [voiceId, destination.id],
          signal: controllers[index].signal,
          refreshSession: async () => {},
          onChannel: (id, state) => states[index].set(id, state),
          onDisconnected: () => {},
        });
      let peer: ReturnType<typeof peerSocket> | undefined;
      try {
        // Infra's single Gateway worker rotates sequential handshakes between targets.
        // Admit both observers before creating the peer so it cannot take their slot.
        for (const index of [0, 1]) {
          watch(index);
          await waitFor(() =>
            [voiceId, destination.id].every(
              (id) => states[index].get(id)?.status === 'ready',
            ),
          );
        }
        expect(states[0].get(voiceId)?.participants).toEqual([]);
        assertDistributedObservers(voiceId);
        peer = peerSocket(owner);
        const activePeer = peer;
        await waitFor(() =>
          activePeer.events.some((event) => event.type === 'connected'),
        );
        peer.command('voice_join', {
          server_id: serverId,
          channel_id: voiceId,
        });
        await waitFor(() =>
          states.every(
            (channels) =>
              channels.get(voiceId)?.participants[0]?.displayName === 'Bruno',
          ),
        );
        expect(states[0].get(voiceId)?.participants[0].user_id).toBe(
          owner.identity.userId,
        );
        console.log(
          'Both handshake transports: authorized names and cross-instance join passed.',
        );
        peer.command('voice_join', {
          server_id: serverId,
          channel_id: destination.id,
        });
        await waitFor(() =>
          states.every(
            (channels) =>
              channels.get(voiceId)?.participants.length === 0 &&
              channels.get(destination.id)?.participants[0]?.displayName ===
                'Bruno',
          ),
        );
        controllers[0].abort();
        states[0].clear();
        controllers[0] = new AbortController();
        watch(0);
        await waitFor(
          () =>
            states[0].get(destination.id)?.participants[0]?.displayName ===
            'Bruno',
        );
        console.log(
          'Switch, final empty roster, and new observation after reconnect passed.',
        );
        peer.socket.close();
        await waitFor(() =>
          states.every(
            (channels) =>
              channels.get(destination.id)?.status === 'ready' &&
              channels.get(destination.id)?.participants.length === 0,
          ),
        );
        if (process.env.DISCORDIA_VOICE_PRESENCE_UI === '1')
          await browserAcceptance(owner, observerEmail, serverId, voiceId);
      } finally {
        controllers.forEach((controller) => controller.abort());
        peer?.socket.close();
        clearActiveSession();
      }
      setActiveSession(outsider);
      const denial = new AbortController();
      let denied: VoiceChannelPresence | undefined;
      web.watch({
        serverId,
        channelIds: [voiceId],
        signal: denial.signal,
        refreshSession: async () => {},
        onChannel: (_id, state) => {
          denied = state;
        },
        onDisconnected: () => {},
      });
      try {
        await waitFor(() => denied?.status === 'unavailable');
        expect(denied?.participants).toEqual([]);
      } finally {
        denial.abort();
        clearActiveSession();
      }
      console.log('Nonmember presence denied and client roster cleared.');
    },
    process.env.DISCORDIA_VOICE_PRESENCE_UI === '1' ? 600_000 : 120_000,
  );
});

async function browserAcceptance(
  owner: AuthenticatedSession,
  observerEmail: string,
  serverId: string,
  voiceId: string,
) {
  await writeFile(
    join(stateDirectory!, 'browser.json'),
    JSON.stringify({ email: observerEmail, serverId, voiceId }),
    { mode: 0o600 },
  );
  console.log(
    'Browser acceptance ready; only disposable fixture metadata is in the state file.',
  );
  const peer = peerSocket(owner);
  try {
    await waitFor(() =>
      peer.events.some((event) => event.type === 'connected'),
    );
    await waitForUi('ui-join');
    peer.command('voice_join', { server_id: serverId, channel_id: voiceId });
    await waitForUi('ui-leave');
    peer.socket.close();
    await waitForUi('ui-finish');
    console.log('Real browser navigation join/leave review completed.');
  } finally {
    peer.socket.close();
  }
}
