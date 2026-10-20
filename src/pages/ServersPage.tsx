import { AdministrationLayout } from '../components/ui/AdministrationLayout';
import { ServerDirectory } from '../features/servers/ServerDirectory';

export function ServersPage() {
  return (
    <AdministrationLayout>
      <h1>Servers</h1>
      <p className="description">
        Platform servers, including communities you have not joined.
      </p>
      <ServerDirectory />
    </AdministrationLayout>
  );
}
