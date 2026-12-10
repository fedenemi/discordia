import { createBrowserRouter, RouterProvider } from 'react-router-dom';

import { SessionGate } from '../features/auth/SessionGate';
import { AdministrationPage } from '../pages/AdministrationPage';
import { LoginPage } from '../pages/LoginPage';
import { MetricsPage } from '../pages/MetricsPage';
import { StatusPage } from '../pages/StatusPage';
import { UsersPage } from '../pages/UsersPage';
import { ServersPage } from '../pages/ServersPage';
import { ServerInvestigationPage } from '../pages/ServerInvestigationPage';
import { UserInvestigationPage } from '../pages/UserInvestigationPage';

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
      { path: '/servers/:serverId', element: <ServerInvestigationPage /> },
      { path: '/users', element: <UsersPage /> },
      { path: '/users/:userId', element: <UserInvestigationPage /> },
      { path: '/metrics', element: <MetricsPage /> },
      { path: '/status', element: <StatusPage /> },
    ],
  },
]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}
