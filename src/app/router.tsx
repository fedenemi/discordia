import { createBrowserRouter, RouterProvider } from 'react-router-dom';

import { SessionGate } from '../features/auth/SessionGate';
import { AdministrationPage } from '../pages/AdministrationPage';
import { LoginPage } from '../pages/LoginPage';
import { MetricsPage } from '../pages/MetricsPage';
import { StatusPage } from '../pages/StatusPage';
import { UsersPage } from '../pages/UsersPage';
import { ServersPage } from '../pages/ServersPage';

const router = createBrowserRouter([
  {
    path: '/login',
    element: <LoginPage />,
  },
  {
    element: <SessionGate />,
    children: [
      { path: '/', element: <AdministrationPage /> },
      { path: '/servers', element: <ServersPage /> },
      { path: '/users', element: <UsersPage /> },
      { path: '/metrics', element: <MetricsPage /> },
      { path: '/status', element: <StatusPage /> },
    ],
  },
]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}
