/** Exercise the production Shared adapter against real Users through Gateway.
 * The shell runner owns disposable identities, credentials, and service cleanup.
 */
import assert from 'node:assert/strict';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../../packages/shared/src/auth/gatewaySessionClient';
import {
  clearActiveSession,
  setActiveSession,
} from '../../packages/shared/src/auth/activeSession';
import { createGatewayUserBlocksAdapter } from '../../packages/shared/src/userBlocks/gatewayUserBlocksAdapter';

const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
const client = createGatewaySessionClient({
  apiBaseUrl: origin,
  refreshTokenDelivery: 'body',
});
const adapter = createGatewayUserBlocksAdapter({ apiBaseUrl: origin });
const signal = () => new AbortController().signal;

async function login(email: string): Promise<AuthenticatedSession> {
  return client.createSession({
    email,
    password: 'user-blocks-test-only-password',
  });
}

async function verify() {
  const owner = await login('block-owner@example.test');
  const target = await login('block-target@example.test');
  setActiveSession(owner);
  assert.equal(await adapter.state(target.identity.userId, signal()), false);

  await adapter.block(target.identity.userId, signal());
  await adapter.block(target.identity.userId, signal());
  assert.equal(await adapter.state(target.identity.userId, signal()), true);
  const page = await adapter.list(null, signal());
  assert.equal(page.blocks.length, 1);
  assert.equal(page.blocks[0].userId, target.identity.userId);
  assert.equal(page.nextCursor, null);

  setActiveSession(target);
  assert.equal(await adapter.state(owner.identity.userId, signal()), false);
  setActiveSession(owner);
  await assert.rejects(adapter.block(owner.identity.userId, signal()), {
    code: 'invalid_target',
  });
  await assert.rejects(
    adapter.block('00000000-0000-4000-8000-000000009999', signal()),
    { code: 'target_not_found' },
  );

  await adapter.unblock(target.identity.userId, signal());
  await adapter.unblock(target.identity.userId, signal());
  assert.equal(await adapter.state(target.identity.userId, signal()), false);
  assert.deepEqual(await adapter.list(null, signal()), {
    blocks: [],
    nextCursor: null,
  });

  clearActiveSession();
  await assert.rejects(adapter.state(target.identity.userId, signal()), {
    code: 'session_expired',
  });
  console.log(
    'Real Gateway user blocks: state, idempotent block/unblock, private list, directionality, invalid targets, and missing session passed.',
  );
}

void verify().catch((error) => {
  clearActiveSession();
  console.error(error);
  process.exitCode = 1;
});
