import { createBrowserRouter, RouterProvider } from 'react-router-dom';

import { InitializationPage } from '../pages/InitializationPage';

const router = createBrowserRouter([
  {
    path: '/',
    element: <InitializationPage />,
  },
]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}
