import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { registrationEnergyStyles as styles } from './registrationEnergy.styles';

type Clock = { time: { value: number } };

export function EnergyParticles({ time, diameter }: Clock & { diameter: number }) {
  return Array.from({ length: 32 }, (_, index) => (
    <EnergyParticle key={index} time={time} diameter={diameter} index={index} />
  ));
}

function EnergyParticle({
  time,
  diameter,
  index,
}: Clock & { diameter: number; index: number }) {
  const angle = (index * 137.508 * Math.PI) / 180;
  const distance = diameter * (0.15 + (index % 5) * 0.045);
  const size = 3 + (index % 4) * 2;
  const particle = useAnimatedStyle(() => {
    const progress = Math.max(
      0,
      Math.min(1, (time.value - 0.065 - (index % 6) * 0.02) / 0.68),
    );
    const travel = 1 - Math.pow(1 - progress, 3);
    return {
      opacity: Math.max(0, Math.min(1, progress * 8, (1 - progress) * 2)),
      transform: [
        { translateX: Math.cos(angle) * distance * travel },
        { translateY: Math.sin(angle) * distance * travel },
        { scale: Math.min(1, progress * 8) * (1 - progress * 0.85) },
      ],
    };
  });
  return (
    <Animated.View
      style={[
        styles.particle,
        { width: size, height: size, borderRadius: size },
        particle,
      ]}
    />
  );
}

export function EnergyHalo({ time, delay }: Clock & { delay: number }) {
  const halo = useAnimatedStyle(() => {
    const progress = Math.max(0, Math.min(1, (time.value - delay) / 0.64));
    return {
      opacity: Math.max(0, Math.min(1, progress * 5, (1 - progress) * 2)),
      transform: [{ scale: 0.25 + 4.75 * (1 - Math.pow(1 - progress, 3)) }],
    };
  });
  return <Animated.View style={[styles.halo, halo]} />;
}

export function EnergyCore({ time }: Clock) {
  const core = useAnimatedStyle(() => ({
    opacity: Math.max(0, Math.min(1, time.value * 7, (0.54 - time.value) * 8)),
    transform: [{ scale: 0.15 + Math.min(1, time.value / 0.54) ** 2 * 2.35 }],
  }));
  return <Animated.View style={[styles.core, core]} />;
}
