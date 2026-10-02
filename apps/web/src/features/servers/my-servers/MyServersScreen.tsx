// apps/web/src/features/servers/my-servers/MyServersScreen.tsx

import './my-servers.css';

import {
  mockServersAdapter,
  ServersAdapter,
  UnreadAdapter,
} from '@discordia/shared';
import { useNavigate } from 'react-router-dom';
import { ServerList } from './ServerList';
import { ROUTES, serverPath } from '../../../core/navigation/routes';

export function MyServersScreen({
  adapter = mockServersAdapter,
  unreadAdapter,
}: Readonly<{
  adapter?: ServersAdapter;
  unreadAdapter?: UnreadAdapter;
}>) {
  const navigate = useNavigate();
  return (
    <ServerList
      adapter={adapter}
      unreadAdapter={unreadAdapter}
      create={() => navigate(`${ROUTES.HOME}/create`)}
      open={(id) => navigate(serverPath(id))}
    />
  );
}
