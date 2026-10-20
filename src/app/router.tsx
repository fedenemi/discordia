import { createBrowserRouter, RouterProvider } from 'react-router-dom';

import { SessionGate } from '../features/auth/SessionGate';
import { AdministrationPage } from '../pages/AdministrationPage';
import { LoginPage } from '../pages/LoginPage';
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
    ],
  },
]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}
