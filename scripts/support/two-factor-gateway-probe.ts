/** Exercise production Shared 2FA clients against real Users through Gateway. */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from '../../packages/shared/src/auth/activeSession';
import { createGatewayLogin } from '../../packages/shared/src/auth/gatewayLogin';
import {
  createGatewaySessionClient,
  type RefreshTokenDelivery,
} from '../../packages/shared/src/auth/gatewaySessionClient';
import { createGatewayTwoFactorAdapter } from '../../packages/shared/src/auth/gatewayTwoFactor';
import { isTwoFactorLoginChallenge } from '../../packages/shared/src/auth/types';

const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
const password = 'CorrectPassword1';

function decodeBase32(value: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const character of value.replace(/=+$/, '').toUpperCase()) {
    const position = alphabet.indexOf(character);
    assert.notEqual(position, -1);
    bits += position.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return Buffer.from(bytes);
}

function totp(secret: string, offset = 0): string {
  const counter = Math.floor(Date.now() / 30_000) + offset;
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', decodeBase32(secret))
    .update(bytes)
    .digest();
  const position = digest[digest.length - 1]! & 0x0f;
  const value = (digest.readUInt32BE(position) & 0x7fffffff) % 1_000_000;
  return value.toString().padStart(6, '0');
}

async function requireChallenge(delivery: RefreshTokenDelivery, email: string) {
  clearActiveSession();
  const result = await createGatewayLogin(
    origin,
    delivery,
  )({ email, password });
  assert.equal(isTwoFactorLoginChallenge(result), true);
  assert.equal(getActiveSession(), undefined);
  if (!isTwoFactorLoginChallenge(result))
    throw new Error('2FA challenge missing');
  return result;
}

async function verifyDelivery(
  delivery: RefreshTokenDelivery,
  sequence: number,
) {
  const email = `app-two-factor-${delivery}-${Date.now()}-${sequence}@example.com`;
  const sessions = createGatewaySessionClient({
    apiBaseUrl: origin,
    refreshTokenDelivery: delivery,
  });
  const registered = await sessions.registerAccount({
    username: `2FA ${delivery} ${sequence}`,
    email,
    password,
  });
  setActiveSession(registered);

  const management = createGatewayTwoFactorAdapter({ apiBaseUrl: origin });
  assert.deepEqual(await management.read(), { enabled: false });
  const enrollment = await management.start();
  assert.match(enrollment.provisioningUri, /^otpauth:\/\/totp\//);
  assert.match(enrollment.manualKey, /^[A-Z2-7]+$/);
  const confirmed = await management.confirm(totp(enrollment.manualKey, -1));
  assert.equal(confirmed.recoveryCodes.length, 10);
  assert.equal((await management.read()).enabled, true);

  const totpChallenge = await requireChallenge(delivery, email);
  await totpChallenge.complete({
    method: 'totp',
    code: totp(enrollment.manualKey),
  });
  assert.ok(getActiveSession()?.accessToken);

  const recoveryChallenge = await requireChallenge(delivery, email);
  await recoveryChallenge.complete({
    method: 'recovery',
    code: confirmed.recoveryCodes[0]!,
  });
  const recoverySession = getActiveSession();
  assert.ok(recoverySession?.accessToken);

  const replayChallenge = await requireChallenge(delivery, email);
  await assert.rejects(
    replayChallenge.complete({
      method: 'recovery',
      code: confirmed.recoveryCodes[0]!,
    }),
    { code: 'invalid_code' },
  );
  assert.equal(getActiveSession(), undefined);

  setActiveSession(recoverySession!);
  await management.disable(password);
  assert.deepEqual(await management.read(), { enabled: false });

  clearActiveSession();
  const ordinary = await createGatewayLogin(
    origin,
    delivery,
  )({ email, password });
  assert.equal(isTwoFactorLoginChallenge(ordinary), false);
  assert.ok(getActiveSession()?.accessToken);
  clearActiveSession();
}

async function verify() {
  await verifyDelivery('cookie', 1);
  await verifyDelivery('body', 2);
  console.log(
    'Real Gateway 2FA: Web cookie and Android body delivery, setup, TOTP, one-use recovery, no premature session, disable, and ordinary login passed.',
  );
}

void verify().catch((error) => {
  clearActiveSession();
  console.error(error);
  process.exitCode = 1;
});
