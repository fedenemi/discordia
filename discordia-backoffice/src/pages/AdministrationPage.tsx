import { AdministrationLayout } from '../components/ui/AdministrationLayout';
import { UserSuspension } from '../features/users/UserSuspension';

export function AdministrationPage() {
  return (
    <AdministrationLayout>
      <h1>Administration</h1>
      <p className="description">Platform management</p>
      <UserSuspension />
    </AdministrationLayout>
  );
}
