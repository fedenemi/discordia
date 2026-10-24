import { AdministrationLayout } from '../components/ui/AdministrationLayout';
import { GlobalMetrics } from '../features/metrics/GlobalMetrics';

export function MetricsPage() {
  return (
    <AdministrationLayout>
      <h1>Platform metrics</h1>
      <p className="description">Explore platform-wide usage over UTC calendar days.</p>
      <GlobalMetrics />
    </AdministrationLayout>
  );
}
