let owner: (() => void) | undefined;

/** One device's JS runtime can capture for one conversation at a time. Claim
 * only after explicit start/accept/join, never on incoming ringing. Retire the
 * previous attempt before permission/capture; stale cleanup cannot release the
 * new owner. This is local media policy, not server-side call authorization.
 */
export function claimConversationAudio(retire: () => void): () => void {
  const previous = owner;
  owner = retire;
  previous?.();
  return () => {
    if (owner === retire) owner = undefined;
  };
}
