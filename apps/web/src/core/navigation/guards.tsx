// apps/web/src/core/navigation/guards.tsx
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { ROUTES } from './routes';

export function RequireAuth({
  isAuthenticated,
}: Readonly<{ isAuthenticated: boolean }>) {
  const location = useLocation();
  if (!isAuthenticated) {
    return <Navigate to={ROUTES.LOGIN} replace state={{ from: location }} />;
  }
  return <Outlet />;
}

export function RequireGuest({
  isAuthenticated,
  redirectTo,
}: Readonly<{ isAuthenticated: boolean; redirectTo: string }>) {
  if (isAuthenticated) {
    return <Navigate to={redirectTo} replace />;
  }
  return <Outlet />;
}
