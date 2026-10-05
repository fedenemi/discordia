// apps/web/src/features/invitations/useInvitationFlow.ts

import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { consumeInvitationToken } from '../auth/routing';
import { ROUTES } from '../../core/navigation/routes';

/**
 * Encapsulates the lifecycle of a pending invitation: where the token
 * comes from, when it stops being "available" (tied to the session in
 * which it was detected), and where to redirect the user after logging in.
 *
 * Same business rule that App.tsx already had, but now it lives
 * in a single place instead of being scattered across separate variables.
 */
export function useInvitationFlow(
  sessionKey: string | undefined,
  isAuthenticated: boolean,
  initialInviteToken?: string,
) {
  const navigate = useNavigate();
  const [inviteToken, setInviteToken] = useState(
    () => initialInviteToken ?? consumeInvitationToken(),
  );
  const inviteSession = useRef<string | undefined>(undefined);
  const inviteCleared = useRef(false);

  const pendingInvite =
    !inviteCleared.current &&
    inviteToken &&
    (inviteSession.current === undefined ||
      inviteSession.current === sessionKey)
      ? inviteToken
      : undefined;

  useEffect(() => {
    if (
      pendingInvite &&
      isAuthenticated &&
      sessionKey &&
      !inviteSession.current
    ) {
      inviteSession.current = sessionKey;
    }
  }, [pendingInvite, isAuthenticated, sessionKey]);

  function clearInvite() {
    inviteCleared.current = true;

    setInviteToken(undefined);
  }

  function leaveInvite() {
    clearInvite();
    navigate(isAuthenticated ? ROUTES.HOME : ROUTES.LOGIN, { replace: true });
  }

  const postLoginDestination = pendingInvite ? ROUTES.INVITE : ROUTES.HOME;

  return { pendingInvite, clearInvite, leaveInvite, postLoginDestination };
}
