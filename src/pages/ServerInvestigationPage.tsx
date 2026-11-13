import { Link, useParams } from 'react-router-dom';

import { AdministrationLayout } from '../components/ui/AdministrationLayout';
import { uuidPattern } from '../features/investigations/investigations';
import { ServerInvestigation } from '../features/investigations/ServerInvestigation';

export function ServerInvestigationPage() {
  const serverId = useParams().serverId ?? '';
  const valid = uuidPattern.test(serverId);
  return (
    <AdministrationLayout>
      <p>
        <Link to="/servers">← Servers</Link>
      </p>
      <h1>Server investigation</h1>
      <p className="description">
        Server details, messaging activity, reports and moderation actions.
      </p>
      {valid ? (
        <ServerInvestigation key={serverId} serverId={serverId.toLowerCase()} />
      ) : (
        <p role="alert" className="error-message">
          This server ID is not valid.
        </p>
      )}
    </AdministrationLayout>
  );
}
