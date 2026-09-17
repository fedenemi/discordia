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
  return AUTH_ROUTES.includes(pathname as AuthRoute)
    ? (pathname as AuthRoute)
    : '/login';
}
