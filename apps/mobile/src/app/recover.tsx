import { mobilePasswordRecovery } from '../core/mobilePasswordRecovery';
import { RecoveryScreen } from '../features/auth/PasswordRecoveryScreen';

export default function RecoveryRoute() {
  return <RecoveryScreen adapter={mobilePasswordRecovery} />;
}
