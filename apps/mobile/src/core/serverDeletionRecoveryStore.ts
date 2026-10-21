/** Device-local locators are separate from credentials and survive logout.
 * The account-wide queue spans adapter replacements so simultaneous server
 * updates cannot overwrite one another. This adapter never sends commands.
 */
import * as SecureStore from 'expo-secure-store';
import { isDeletionServerId, type ServerDeletionRecoveryStore } from '@discordia/shared';
type Storage = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
};
const updates = new Map<string, Promise<void>>();
async function serialized<T>(key: string, action: () => Promise<T>): Promise<T> {
  const result = (updates.get(key) ?? Promise.resolve()).then(action);
  const tail = result.then(
    () => {},
    () => {},
  );
  updates.set(key, tail);
  try {
    return await result;
  } finally {
    if (updates.get(key) === tail) updates.delete(key);
  }
}
function recoveryKey(userId: string) {
  if (!isDeletionServerId(userId)) throw new Error('Invalid recovery account');
  return `discordia.server-deletion-recovery.v1.${userId}`;
}
/** Malformed locators never authenticate, exclude a server or establish status. */
function decodeReferences(raw: string | null): readonly string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value)
      ? [
          ...new Set(
            value.filter(
              (id): id is string => typeof id === 'string' && isDeletionServerId(id),
            ),
          ),
        ]
      : [];
  } catch {
    return [];
  }
}
export function createServerDeletionRecoveryStore(
  storage: Storage = SecureStore,
): ServerDeletionRecoveryStore {
  async function read(userId: string) {
    return decodeReferences(await storage.getItemAsync(recoveryKey(userId)));
  }
  async function update(userId: string, serverId: string, remove: boolean) {
    if (!isDeletionServerId(serverId)) throw new Error('Invalid recovery server');
    await serialized(recoveryKey(userId), async () => {
      const existing = await read(userId);
      const next = remove
        ? existing.filter(id => id !== serverId)
        : [...new Set([...existing, serverId])];
      await storage.setItemAsync(recoveryKey(userId), JSON.stringify(next));
    });
  }
  return {
    read: userId => serialized(recoveryKey(userId), () => read(userId)),
    remember: (userId, serverId) => update(userId, serverId, false),
    forget: (userId, serverId) => update(userId, serverId, true),
  };
}
export const serverDeletionRecoveryStore = createServerDeletionRecoveryStore();
