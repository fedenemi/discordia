import type { ViewProps } from 'react-native';
import { useState } from 'react';
import { MotionView } from '../../components/ui/MotionView';
import { useRegistrationDashboardReveal } from '../auth/RegistrationDashboard';

/** Keep one view identity while the registration timeline releases each section.
 * Ordinary entrances remain available outside that arrival; completion cannot
 * replay them or replace the server list's request and unread owners.
 */
export function DashboardReveal({
  stage,
  ordinaryEntrance = false,
  ...props
}: ViewProps & {
  stage: 0 | 120 | 260 | 420;
  ordinaryEntrance?: boolean;
}) {
  const { phase } = useRegistrationDashboardReveal();
  const [arrivedDuringRegistration] = useState(
    () => phase === 'waiting' || phase === 'assembling',
  );
  const registration = arrivedDuringRegistration && phase !== 'idle';
  return (
    <MotionView
      {...props}
      active={registration ? phase !== 'complete' : ordinaryEntrance}
      start={phase !== 'waiting'}
      delay={registration ? stage : 0}
      duration={
        registration ? (stage === 0 ? 420 : stage === 420 ? 580 : 500) : undefined
      }
      distance={registration ? (stage === 420 ? 16 : 8) : 12}
      scaleFrom={registration ? 0.98 : 1}
    />
  );
}
