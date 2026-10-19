/** Metadata invalidation only: subscribers retain their own login-scoped data.
 * Coalesce focus/visibility and edit notifications in one microtask. No timer,
 * network request, socket or profile data is owned by this notification surface.
 * A committed edit forces a new read even when a focus refresh is already pending;
 * that older read may have selected a snapshot before the mutation committed.
 */
const listeners = new Set<(force: boolean) => void>();
let queued = false;
let forced = false;

export function refreshProfileSummaries(force = false) {
  forced ||= force;
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    const currentForce = forced;
    forced = false;
    for (const listener of listeners) listener(currentForce);
  });
}

export function subscribeToProfileRefresh(listener: (force: boolean) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
