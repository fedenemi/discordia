import {
  getSessionState,
  setAuthenticatedUser,
  type ProfileReader,
} from '@discordia/shared';

/**
 * Restore the saved login and then learn who it belongs to.
 *
 * A cookie refresh returns credentials and identity claims only, so after a
 * page reload the app has a session but no name to show. The profile read is
 * best-effort: if it fails the session stays valid and the workspace falls back
 * to a neutral label, because a profile outage must not sign the user out.
 */
export function createProfileAwareRestore(
  refresh: () => Promise<void>,
  readProfile: ProfileReader,
): () => Promise<void> {
  return async () => {
    await refresh();
    if (getSessionState().user) return;
    try {
      // The email is not part of the profile; it stays unknown after a reload.
      const provisional = { email: '', displayName: '' };
      const { displayName } = await readProfile(provisional);
      if (getSessionState().session) {
        setAuthenticatedUser({ email: '', displayName });
      }
    } catch {
      // Keep the restored session; only the display name is missing.
    }
  };
}
