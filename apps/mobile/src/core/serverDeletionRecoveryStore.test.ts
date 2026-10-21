import { expect, it, vi } from 'vitest';
import { createServerDeletionRecoveryStore } from './serverDeletionRecoveryStore';
vi.mock('expo-secure-store', () => ({}));
const user = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const a = '00000000-0000-4000-8000-000000000025';
const b = '00000000-0000-4000-8000-000000000026';
const key = (id: string) => `discordia.server-deletion-recovery.v1.${id}`;
function setup() {
  const values = new Map<string, string>();
  const io = {
    getItemAsync: vi.fn(async (id: string) => values.get(id) ?? null),
    setItemAsync: vi.fn(async (id: string, value: string) => {
      values.set(id, value);
    }),
  };
  const create = () => createServerDeletionRecoveryStore(io);
  return { values, io, create, store: create() };
}
it('serializes concurrent account updates across replacement adapters', async () => {
  const h = setup();
  await Promise.all([
    h.store.remember(user, a),
    h.create().remember(user, b),
    h.store.forget(user, a),
    h.create().remember(other, a),
  ]);
  expect(await h.store.read(user)).toEqual([b]);
  expect(await h.store.read(other)).toEqual([a]);
  expect([...h.values.keys()].sort()).toEqual([key(user), key(other)].sort());
  expect(h.values.get(key(user))).toBe(JSON.stringify([b]));
});
it('retains only deduplicated UUIDs and survives creation of a new adapter', async () => {
  const h = setup();
  h.values.set(key(user), JSON.stringify([a, 'name', { token: 'invalid' }, a, b]));
  expect(await h.store.read(user)).toEqual([a, b]);
  await h.store.remember(user, a);
  expect(await h.create().read(user)).toEqual([a, b]);
  expect(await h.store.read(other)).toEqual([]);
});
it.each(['{bad', '{}', '"server"', 'null'])('ignores malformed record %s', async raw => {
  const h = setup();
  h.values.set(key(user), raw);
  expect(await h.store.read(user)).toEqual([]);
});
it('propagates storage failures and admits a later explicit operation', async () => {
  const h = setup();
  h.io.setItemAsync.mockImplementationOnce(async () => {
    throw new Error('unavailable');
  });
  await expect(h.store.remember(user, a)).rejects.toThrow('unavailable');
  await h.store.remember(user, b);
  expect(await h.store.read(user)).toEqual([b]);
});
it('rejects invalid account/server identifiers before persisting', async () => {
  const h = setup();
  await expect(h.store.remember(user, 'name')).rejects.toThrow('Invalid recovery server');
  expect(() => h.store.read('email@example.test')).toThrow('Invalid recovery account');
  expect(h.values.size).toBe(0);
});
