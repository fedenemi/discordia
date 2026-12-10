/** Translate stable error categories, never arbitrary backend messages, into UI text. */
export function sessionMessage(code: string | null): string {
  switch (code) {
    case 'invalid_credentials':
      return 'Invalid email or password.';
    case 'invalid_two_factor_code':
      return 'That code is incorrect or has expired. Check it and try again.';
    case 'invalid_two_factor_challenge':
      return 'The verification step expired or is no longer valid. Sign in again with your email and password.';
    case 'two_factor_attempts_exceeded':
      return 'Too many incorrect codes. Sign in again with your email and password.';
    case 'rate_limited':
      return 'Too many attempts in a short time. Wait a minute and try again.';
    case 'two_factor_unavailable':
      return 'Two-factor verification is temporarily unavailable. Try signing in again later.';
    case 'staff_required':
      return 'This account does not have staff access.';
    case 'logout_failed':
      return 'Logout could not be confirmed. Please retry before leaving this browser.';
    case 'untrusted_origin':
      return 'This browser origin is not allowed to renew the session. Check the Users configuration.';
    case 'browser_unavailable':
      return 'Session coordination requires browser storage and Web Locks. Use a supported browser over HTTPS or localhost.';
    case 'invalid_response':
      return 'The session response could not be verified. Please try again.';
    case 'invalid_session':
      return 'Your session is no longer valid. Please sign in again.';
    case 'session_changed':
      return 'The browser session changed in another tab. Sign in or restore the current session.';
    default:
      return 'The service could not be reached or could not complete the request. Please retry.';
  }
}
