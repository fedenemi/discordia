import {
  parseRecoveryCredentials,
  type RecoveryCredentials,
} from '@discordia/shared';

export type AuthRoute =
  | '/login'
  | '/register'
  | '/recover'
  | '/reset-password'
  | '/home'
  | '/profile';

const AUTH_ROUTES: readonly AuthRoute[] = [
  '/login',
  '/register',
  '/recover',
  '/reset-password',
  '/home',
  '/profile',
];

export function routeFromPathname(pathname: string): AuthRoute {
  if (pathname === '/password-recovery') return '/reset-password';
  return AUTH_ROUTES.includes(pathname as AuthRoute)
    ? (pathname as AuthRoute)
    : '/login';
}

type RecoveryLocation = Pick<Location, 'hash' | 'pathname' | 'search'>;
type RecoveryHistory = Pick<History, 'replaceState'>;

/**
 * Consume recovery proof before any remote request can observe browser navigation.
 *
 * Notifications places the proof in the fragment specifically because fragments are
 * not included in HTTP requests. Removing it immediately also keeps it out of copied
 * URLs and later browser navigation while the parsed values remain in component memory.
 */
export function consumeRecoveryCredentials(
  location: RecoveryLocation = window.location,
  history: RecoveryHistory = window.history,
): RecoveryCredentials | undefined {
  if (!['/password-recovery', '/reset-password'].includes(location.pathname)) {
    return undefined;
  }
  const credentials = parseRecoveryCredentials(location.hash);
  if (location.hash) {
    history.replaceState(null, '', `${location.pathname}${location.search}`);
  }
  return credentials;
}
