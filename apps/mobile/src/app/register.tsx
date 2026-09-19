import { mobileGatewaySession } from '../core/mobileGatewaySession';
import { RegisterScreen } from '../features/auth/RegisterScreen';

export default function RegisterRoute() {
  return <RegisterScreen register={mobileGatewaySession.register} />;
}
