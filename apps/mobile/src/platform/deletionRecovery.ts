import type { ServerDeletionRecoveryStore } from '@discordia/shared';
import * as SecureStore from 'expo-secure-store';

import {
  parseDeletionReferences,
  withDeletionReference,
} from '../features/admin/adminModel';
import { gatewayStorageKey } from './gatewayEnvironment';

const KEY = gatewayStorageKey('discordia.serverDeletions');

/** Serialises writes: two read-modify-write updates must not interleave. */
let queue: Promise<void> = Promise.resolve();

async function update(userId: string, serverId: string, present: boolean) {
  const run = async () => {
    const all = parseDeletionReferences(await SecureStore.getItemAsync(KEY));
    const next = withDeletionReference(all, userId, serverId, present);
    await SecureStore.setItemAsync(KEY, JSON.stringify(next));
  };
  const result = queue.then(run);
  queue = result.catch(() => undefined);
  return result;
}

/**
 * Remembers, per user, the servers whose deletion was requested. The shared
 * deletion flow writes the reference *before* sending the command, so an
 * interrupted request can still be checked later. Only ids are stored, never
 * the confirmation text or a credential.
 */
export const deletionRecoveryStore: ServerDeletionRecoveryStore = {
  read: async userId =>
    parseDeletionReferences(await SecureStore.getItemAsync(KEY))[userId] ?? [],
  remember: (userId, serverId) => update(userId, serverId, true),
  forget: (userId, serverId) => update(userId, serverId, false),
};
