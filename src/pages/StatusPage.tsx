import { AdministrationLayout } from '../components/ui/AdministrationLayout';
import { PlatformStatus } from '../features/platformStatus/PlatformStatus';

export function StatusPage() {
  return (
    <AdministrationLayout>
      <h1>Platform status</h1>
      <PlatformStatus />
    </AdministrationLayout>
  );
}
