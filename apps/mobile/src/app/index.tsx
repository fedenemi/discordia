import { AuthScreen } from '../features/auth/AuthScreen';
import { mockAuthAdapter } from '@discordia/shared';

export default function LoginRoute() {
  return <AuthScreen login={mockAuthAdapter.login} />;
}
