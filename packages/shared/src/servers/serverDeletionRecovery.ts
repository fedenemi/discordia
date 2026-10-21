/** Serialize save/cleanup for competing intents, including storage replacement.
 * This queue coordinates device-local references; it never retries a command.
 */
const entries = new Map<string, Promise<void>>();

/** Hold the account/server slot through definitive cleanup so a canceled unsent
 * intent cannot erase the replacement's recovery reference. Other servers do not
 * wait for this operation; concrete stores serialize their account-wide updates.
 */
export async function serializeDeletionReference<T>(
  userId: string,
  serverId: string,
  run: () => Promise<T>,
): Promise<T> {
  const key = `${userId}\0${serverId}`;
  const previous = entries.get(key) ?? Promise.resolve();
  const result = previous.then(run);
  const tail = result.then(
    () => {},
    () => {},
  );
  entries.set(key, tail);
  try {
    return await result;
  } finally {
    if (entries.get(key) === tail) entries.delete(key);
  }
}
