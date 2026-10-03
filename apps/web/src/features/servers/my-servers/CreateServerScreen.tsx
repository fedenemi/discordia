// apps/web/src/features/servers/my-servers/CreateServerScreen.tsx

import './my-servers.css';

import { useNavigate } from 'react-router-dom';
import { mockServersAdapter, ServersAdapter } from '@discordia/shared';
import { CreateServer } from './CreateServer';
import { ROUTES, serverPath } from '../../../core/navigation/routes';

export function CreateServerScreen({
  adapter = mockServersAdapter,
}: Readonly<{ adapter?: ServersAdapter }>) {
  const navigate = useNavigate();
  return (
    <CreateServer
      adapter={adapter}
      cancel={() => navigate(ROUTES.HOME)}
      created={(server) => navigate(serverPath(server.id), { replace: true })}
    />
  );
}
