import { Stack } from 'expo-router';
import { useMotionPreference } from './motion';
import { useRegistrationDashboardReveal } from '../../features/auth/RegistrationDashboard';

export function MotionStack() {
  const reduced = useMotionPreference();
  const { skipSlide } = useRegistrationDashboardReveal();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        animation: reduced ? 'none' : 'slide_from_right',
        animationDuration: 300,
      }}>
      <Stack.Screen
        name="home"
        options={{ animation: reduced || skipSlide ? 'none' : 'slide_from_right' }}
      />
    </Stack>
  );
}
