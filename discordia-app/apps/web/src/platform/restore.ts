import {
  getSessionState,
  isTwoFactorLoginChallenge,
  resolveProfileUser,
  setAuthenticatedUser,
  type AuthenticatedUser,
  type GoogleLoginHandler,
  type LoginHandler,
  type ProfileReader,
} from '@discordia/shared';

async function resolveBestEffort(
  user: AuthenticatedUser,
  readProfile: ProfileReader,
): Promise<AuthenticatedUser> {
  try {
    return await resolveProfileUser(user, readProfile);
  } catch {
    return user;
  }
}

/**
 * Replace the provisional email-derived login label with the authoritative
 * profile name before publishing the signed-in user. A failed profile read
 * keeps the provisional label so an outage never blocks login.
 */
export function createProfileAwareLogin(
  login: LoginHandler,
  readProfile: ProfileReader,
): LoginHandler {
  return async (input) => {
    const result = await login(input);
    if (isTwoFactorLoginChallenge(result)) {
      return {
        ...result,
        complete: async (factor) =>
          resolveBestEffort(await result.complete(factor), readProfile),
      };
    }
    return resolveBestEffort(result, readProfile);
  };
}

/** Same profile resolution for Google sign-in; keeps the provisional label on failure. */
export function createProfileAwareGoogleLogin(
  login: GoogleLoginHandler,
  readProfile: ProfileReader,
): GoogleLoginHandler {
  return async (input) => resolveBestEffort(await login(input), readProfile);
}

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
