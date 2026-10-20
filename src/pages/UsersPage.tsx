import { AdministrationLayout } from '../components/ui/AdministrationLayout';
import { UserDirectory } from '../features/users/UserDirectory';

export function UsersPage() {
  return (
    <AdministrationLayout>
      <h1>Users</h1>
      <p className="description">Find accounts by email or name and account status.</p>
      <UserDirectory />
    </AdministrationLayout>
  );
}
