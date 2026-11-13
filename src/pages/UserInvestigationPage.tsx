import { Link, useParams } from 'react-router-dom';

import { AdministrationLayout } from '../components/ui/AdministrationLayout';
import { uuidPattern } from '../features/investigations/investigations';
import { UserInvestigation } from '../features/investigations/UserInvestigation';

export function UserInvestigationPage() {
  const userId = useParams().userId ?? '';
  const valid = uuidPattern.test(userId);
  return (
    <AdministrationLayout>
      <p>
        <Link to="/users">← Users</Link>
      </p>
      <h1>User investigation</h1>
      <p className="description">
        Account, activity, servers, reports and moderation actions for one user.
      </p>
      {valid ? (
        <UserInvestigation key={userId} userId={userId.toLowerCase()} />
      ) : (
        <p role="alert" className="error-message">
          This user ID is not valid.
        </p>
      )}
    </AdministrationLayout>
  );
}
