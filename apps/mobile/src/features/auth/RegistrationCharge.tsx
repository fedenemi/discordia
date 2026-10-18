import { useEffect, type Ref } from 'react';
import { Text, View } from 'react-native';
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { MotionPressable } from '../../components/ui/MotionPressable';
import { motion, useMotionPreference } from '../../components/ui/motion';
import { registrationEnergyStyles as styles } from './registrationEnergy.styles';

type Props = {
  progress: number;
  ready: boolean;
  busy: boolean;
  blocked: boolean;
  complete: boolean;
  onPress: () => void;
  buttonRef: Ref<View>;
};
function useChargeFeedback(progress: number, busy: boolean) {
  const reduced = useMotionPreference();
  const fill = useSharedValue(progress);
  const compression = useSharedValue(1);
  useEffect(() => {
    cancelAnimation(fill);
    cancelAnimation(compression);
    const config = {
      duration: reduced ? 0 : 450,
      easing: motion.easing,
      reduceMotion: ReduceMotion.System,
    };
    fill.value = withTiming(progress, config);
    compression.value = withTiming(busy && !reduced ? 0.95 : 1, config);
    return () => {
      cancelAnimation(fill);
      cancelAnimation(compression);
    };
  }, [progress, busy, reduced, fill, compression]);
  const filling = useAnimatedStyle(() => ({ transform: [{ scaleX: fill.value }] }));
  const bloom = useAnimatedStyle(() => ({
    left: `${fill.value * 100}%`,
    opacity: fill.value * 0.65,
  }));
  const charging = useAnimatedStyle(() => ({
    transform: [{ scale: compression.value }],
  }));
  return { filling, bloom, charging };
}

export function RegistrationCharge({
  progress,
  ready,
  busy,
  blocked,
  complete,
  onPress,
  buttonRef,
}: Props) {
  const { filling, bloom, charging } = useChargeFeedback(progress, busy);
  const status = busy
    ? 'Creando cuenta…'
    : complete
      ? '¡Cuenta creada!'
      : blocked
        ? 'Cambiá un dato para volver a intentar.'
        : ready
          ? 'Todo listo para entrar.'
          : 'Completá los cuatro campos para crear tu cuenta.';
  return (
    <View>
      <Animated.View
        ref={buttonRef}
        collapsable={false}
        style={[
          styles.charge,
          ready && styles.ready,
          blocked && styles.blocked,
          charging,
        ]}>
        <MotionPressable
          accessibilityLabel="Crear cuenta"
          accessibilityRole="button"
          accessibilityState={{ disabled: !ready || busy || blocked || complete, busy }}
          accessibilityHint={status}
          disabled={!ready || busy || blocked || complete}
          onPress={onPress}
          style={styles.button}>
          <View
            pointerEvents="none"
            style={styles.fillClip}
            accessible={false}
            importantForAccessibility="no-hide-descendants">
            <Animated.View style={[styles.fill, ready && styles.fillReady, filling]} />
            <Animated.View style={[styles.bloom, bloom]} />
          </View>
          <Text style={[styles.label, ready && styles.labelReady]}>
            {busy ? 'Creando cuenta…' : complete ? '¡Cuenta creada!' : 'Crear cuenta'} ↗
          </Text>
        </MotionPressable>
      </Animated.View>
      <Text accessibilityLiveRegion="polite" style={styles.status}>
        {status}
      </Text>
    </View>
  );
}
