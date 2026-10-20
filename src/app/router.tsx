import { createBrowserRouter, RouterProvider } from 'react-router-dom';

import { SessionGate } from '../features/auth/SessionGate';
import { AdministrationPage } from '../pages/AdministrationPage';
import { LoginPage } from '../pages/LoginPage';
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
    ],
  },
]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}
