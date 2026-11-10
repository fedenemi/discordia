/** Disposable real-Gateway probe. Never print credentials or private payloads. */
import { randomUUID } from 'node:crypto';
import {
  createGatewaySessionClient,
  GatewaySessionError,
  type AuthenticatedSession,
} from '../../packages/shared/src/auth/gatewaySessionClient';
import {
  clearActiveSession,
  setActiveSession,
} from '../../packages/shared/src/auth/activeSession';
import {
  createGatewayProfileReader,
  createGatewayProfileUpdater,
} from '../../packages/shared/src/profile/gatewayProfile';
import { createGatewayPresenceAdapter } from '../../packages/shared/src/presence/gateway';
import { PresenceSession } from '../../packages/shared/src/presence/session';
import {
  parsePresenceFrame,
  type PresenceFrame,
} from '../../packages/shared/src/presence/protocol';

const base = process.argv[2];
if (!base) throw new Error('Supply an isolated Gateway URL');
let phase = 'registration';
const accounts: AuthenticatedSession[] = [];
const sockets: WebSocket[] = [];
const owners: PresenceSession[] = [];
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function open(url: string, token: string) {
  const socket = new WebSocket(url, [
    'discordia.auth.v1',
    `discordia.jwt.${token}`,
  ]);
  sockets.push(socket);
  return socket;
}
async function wait(check: () => boolean, label: string, timeout = 20_000) {
  phase = label;
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(`Timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
async function observer(session: AuthenticatedSession, userId: string) {
  const url = new URL('/ws', base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = open(url.toString(), session.accessToken);
  const frames: PresenceFrame[] = [];
  let status: string | undefined;
  socket.addEventListener('message', (event) => {
    const frame = parsePresenceFrame(JSON.parse(String(event.data)));
    if (!frame) return;
    frames.push(frame);
    if ('statuses' in frame)
      status =
        frame.statuses.find((row) => row.user_id === userId)?.status ?? status;
  });
  await wait(
    () => frames.some((frame) => frame.type === 'connected'),
    'observer admission',
  );
  socket.send(
    JSON.stringify({
      type: 'presence.subscribe.v1',
      subscription_id: randomUUID(),
      user_ids: [userId],
    }),
  );
  await wait(
    () => frames.some((frame) => frame.type === 'presence.snapshot.v1'),
    'observer baseline',
  );
  return { socket, status: () => status };
}
function actor(
  adapter: ReturnType<typeof createGatewayPresenceAdapter>,
  userId: string,
) {
  const owner = new PresenceSession(adapter);
  owners.push(owner);
  owner.mount();
  owner.observe([userId]);
  owner.start();
  return owner;
}
async function preferences(observed: { status(): string | undefined }) {
  const update = createGatewayProfileUpdater(base);
  const read = createGatewayProfileReader(base);
  const user = { email: 'probe@example.test', displayName: 'Presence probe' };
  for (const [preference, visible] of [
    ['do_not_disturb', 'do_not_disturb'],
    ['invisible', 'offline'],
  ] as const) {
    const profile = await update({ activityPreference: preference });
    check(
      profile.activityPreference === preference,
      'Preference acknowledgement mismatch',
    );
    await wait(
      () => observed.status() === visible,
      'manual preference propagation',
    );
    check(
      (await read(user)).activityPreference === preference,
      'Preference persistence mismatch',
    );
  }
  await update({ activityPreference: 'automatic' });
}
async function run() {
  const client = createGatewaySessionClient({
    apiBaseUrl: base,
    refreshTokenDelivery: 'body',
  });
  for (let n = 0; n < 2; n++)
    accounts.push(
      await client.registerAccount({
        username: 'Presence probe',
        email: `presence-app-${randomUUID()}@example.com`,
        password: `Presence-${randomUUID()}9A`,
      }),
    );
  const [self, other] = accounts;
  setActiveSession(self);
  const adapter = createGatewayPresenceAdapter(base, open);
  const owner = actor(adapter, self.identity.userId);
  const observed = await observer(other, self.identity.userId);
  await wait(
    () => owner.getSnapshot().connection === 'connected',
    'heartbeat negotiation',
  );
  check(
    owner.getSnapshot().idleTimeoutSeconds === 2,
    'Probe requires two-second idle configuration',
  );
  await wait(() => observed.status() === 'idle', 'automatic idle');
  owner.recordActivity();
  await wait(() => observed.status() === 'online', 'interaction online');
  await preferences(observed);
  const second = actor(adapter, self.identity.userId);
  await wait(() => observed.status() === 'online', 'second lease');
  owner.suspend();
  check(observed.status() !== 'offline', 'Closing one lease hid another');
  await wait(
    () => observed.status() === 'idle',
    'remaining lease stays connected',
  );
  second.dispose();
  await wait(() => observed.status() === 'offline', 'last lease disconnect');
  owner.resume();
  await wait(() => observed.status() === 'online', 'reconnect activity');
  await wait(
    () => owner.getSnapshot().statuses.size > 0,
    'reconnected observation snapshot',
  );
  clearActiveSession();
  await wait(() => observed.status() === 'offline', 'logout cleanup');
  console.log(
    'Presence Gateway probe passed: preference persistence, idle/activity, invisible, DND, multiple leases, reconnect and logout.',
  );
}
async function cleanup() {
  owners.forEach((owner) => owner.dispose());
  sockets.forEach((socket) => socket.close());
  clearActiveSession();
  for (const session of accounts) {
    const response = await fetch(`${base}/api/v1/users/sessions/current`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${session.accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    check(response.status === 204, 'Probe session cleanup failed');
  }
}
void run()
  .finally(cleanup)
  .catch((error) => {
    const code =
      error instanceof GatewaySessionError
        ? error.code
        : 'assertion_or_transport_failure';
    console.error(
      `Presence Gateway probe failed during ${phase}: ${code}. Inspect isolated service diagnostics.`,
    );
    process.exitCode = 1;
  });
