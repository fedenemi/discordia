import { vi } from 'vitest';

export const sessionId = '00000000-0000-4000-8000-000000000001';
export function sessionBody(overrides: Record<string, unknown> = {}) {
  return {
    access_token: 'header.payload.signature',
    token_type: 'Bearer',
    access_token_expires_at: new Date(Date.now() + 900_000).toISOString(),
    session_expires_at: new Date(Date.now() + 604_800_000).toISOString(),
    identity: {
      user_id: '00000000-0000-4000-8000-000000000002',
      session_id: sessionId,
      is_staff: true,
    },
    ...overrides,
  };
}
/** Users' `202` answer to a correct password when the account has two-factor enabled. */
export function challengeBody(overrides: Record<string, unknown> = {}) {
  return {
    two_factor_required: true,
    challenge: 'first-factor-proof',
    expires_at: new Date(Date.now() + 300_000).toISOString(),
    ...overrides,
  };
}
export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Model the browser's exclusive lock, including two independent stores/tabs. */
export function browserSessionSupport() {
  localStorage.clear();
  let tail = Promise.resolve();
  const request = vi.fn((_name: string, operation: () => Promise<unknown>) => {
    const current = tail.then(operation);
    tail = current.then(
      () => undefined,
      () => undefined,
    );
    return current;
  });
  vi.stubGlobal('navigator', { locks: { request } });
  return request;
}
