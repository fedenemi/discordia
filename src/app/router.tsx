import { createBrowserRouter, RouterProvider } from 'react-router-dom';

import { SessionGate } from '../features/auth/SessionGate';
import { AdministrationPage } from '../pages/AdministrationPage';
import { LoginPage } from '../pages/LoginPage';

const router = createBrowserRouter([
  {
    path: '/login',
    element: <LoginPage />,
  },
  {
    element: <SessionGate />,
    children: [{ path: '/', element: <AdministrationPage /> }],
  },
]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}
