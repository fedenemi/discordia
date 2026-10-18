import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { BackHandler, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useMotionPreference } from '../../components/ui/motion';
import { registrationEnergyStyles as styles } from './registrationEnergy.styles';
import { EnergyCore, EnergyHalo, EnergyParticles } from './EnergyParticles';
import { RegistrationDashboard, type DashboardPhase } from './RegistrationDashboard';
export { useRegistrationDashboardReveal } from './RegistrationDashboard';

export type EnergyOrigin = { x: number; y: number };
type Celebrate = (
  origin: EnergyOrigin | undefined,
  reveal: () => void,
  dashboard?: boolean,
) => void;
const RegistrationEnergy = createContext<Celebrate>((_origin, reveal) => reveal());
export const useRegistrationEnergy = () => useContext(RegistrationEnergy);

/** Root ownership lets navigation reveal its destination behind the final fade. */
export function RegistrationEnergyProvider({ children }: { children: ReactNode }) {
  const sequence = useRegistrationSequence();
  const { width, height } = useWindowDimensions();
  useRegistrationEffects(sequence);
  const celebrate: Celebrate = (point, next, dashboard = false) =>
    startRegistration(
      sequence,
      point ?? { x: width / 2, y: height / 2 },
      next,
      dashboard,
    );
  return (
    <RegistrationEnergy.Provider value={celebrate}>
      <RegistrationDashboard.Provider
        value={{
          phase: sequence.phase,
          skipSlide: sequence.skipSlide,
          cancel: sequence.cancel,
        }}>
        <View style={styles.root}>
          <View
            style={styles.root}
            pointerEvents={sequence.blocked ? 'none' : 'auto'}
            accessibilityElementsHidden={sequence.blocked}
            importantForAccessibility={sequence.blocked ? 'no-hide-descendants' : 'auto'}>
            {children}
          </View>
          {sequence.origin && !sequence.reduced && (
            <RegistrationBurst
              origin={sequence.origin}
              diameter={Math.hypot(width, height) * 2.2}
            />
          )}
        </View>
      </RegistrationDashboard.Provider>
    </RegistrationEnergy.Provider>
  );
}

/** Keep presentation timers above routes without delaying authoritative session
 * success. Completion retains the arrival until departure, preventing an ordinary
 * entrance from replaying; cancel also retires a pending route callback.
 */
function useRegistrationSequence() {
  const [origin, setOrigin] = useState<EnergyOrigin>();
  const [phase, setPhase] = useState<DashboardPhase>('idle');
  const [skipSlide, setSkipSlide] = useState(false);
  const reduced = useMotionPreference();
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const reveal = useRef<(() => void) | undefined>(undefined);
  const finishNavigation = useCallback(() => {
    const next = reveal.current;
    reveal.current = undefined;
    next?.();
  }, []);
  const cancel = useCallback(() => {
    timers.current.forEach(clearTimeout);
    reveal.current = undefined;
    setOrigin(undefined);
    setPhase('idle');
    setSkipSlide(false);
  }, []);
  const blocked =
    !reduced && (Boolean(origin) || phase === 'waiting' || phase === 'assembling');
  return {
    origin,
    setOrigin,
    phase,
    setPhase,
    skipSlide,
    setSkipSlide,
    reduced,
    timers,
    reveal,
    finishNavigation,
    cancel,
    blocked,
  };
}

/** Changing the OS preference cancels motion; Back stays owned until assembly ends. */
function useRegistrationEffects({
  reduced,
  blocked,
  timers,
  finishNavigation,
  cancel,
}: ReturnType<typeof useRegistrationSequence>) {
  useEffect(() => {
    timers.current.forEach(clearTimeout);
    const reset = reduced
      ? setTimeout(() => {
          finishNavigation();
          cancel();
        }, 0)
      : undefined;
    return () => {
      if (reset) clearTimeout(reset);
      timers.current.forEach(clearTimeout);
    };
  }, [reduced, cancel, finishNavigation, timers]);
  useEffect(() => {
    if (!blocked) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => back.remove();
  }, [blocked]);
}

/** Disable only the incoming home slide, then restore it while coverage remains. */
function startRegistration(
  sequence: ReturnType<typeof useRegistrationSequence>,
  point: EnergyOrigin,
  next: () => void,
  dashboard: boolean,
) {
  const {
    timers,
    finishNavigation,
    cancel,
    reduced,
    reveal,
    setPhase,
    setSkipSlide,
    setOrigin,
  } = sequence;
  finishNavigation();
  cancel();
  if (reduced) {
    next();
    return;
  }
  reveal.current = next;
  setPhase(dashboard ? 'waiting' : 'idle');
  setSkipSlide(dashboard);
  setOrigin(point);
  timers.current = [
    setTimeout(finishNavigation, 1600),
    setTimeout(() => setOrigin(undefined), 2800),
    ...(dashboard
      ? [
          setTimeout(() => setSkipSlide(false), 1900),
          setTimeout(() => setPhase('assembling'), 2400),
          setTimeout(() => setPhase('complete'), 3400),
        ]
      : []),
  ];
}

function RegistrationBurst({
  origin,
  diameter,
}: {
  origin: EnergyOrigin;
  diameter: number;
}) {
  const time = useSharedValue(0);
  useEffect(() => {
    time.value = withTiming(1, {
      duration: 2800,
      easing: Easing.bezier(0, 0, 1, 1),
      reduceMotion: ReduceMotion.System,
    });
    return () => cancelAnimation(time);
  }, [time]);
  const wave = useAnimatedStyle(() => {
    const spread = Math.max(0, Math.min(1, (time.value - 0.3) / 0.24));
    return {
      opacity: Math.min(1, (1 - time.value) / 0.36),
      transform: [{ scale: spread * spread * (3 - 2 * spread) }],
    };
  });
  return (
    <View
      style={StyleSheet.absoluteFill}
      accessibilityViewIsModal
      accessibilityLiveRegion="polite">
      <Text style={styles.announcement}>Cuenta creada. Entrando a tu comunidad…</Text>
      <View
        pointerEvents="none"
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.source, { left: origin.x, top: origin.y }]}>
        <EnergyCore time={time} />
        {Array.from({ length: 12 }, (_, index) => (
          <EnergyBeam key={index} angle={index * 30} diameter={diameter} time={time} />
        ))}
        <EnergyHalo time={time} delay={0.06} />
        <EnergyHalo time={time} delay={0.15} />
        <Animated.View
          style={[
            styles.wave,
            {
              width: diameter,
              height: diameter,
              borderRadius: diameter / 2,
              left: -diameter / 2,
              top: -diameter / 2,
            },
            wave,
          ]}
        />
        <EnergyParticles time={time} diameter={diameter} />
      </View>
    </View>
  );
}

function EnergyBeam({
  angle,
  diameter,
  time,
}: {
  angle: number;
  diameter: number;
  time: { value: number };
}) {
  const beam = useAnimatedStyle(() => ({
    opacity: Math.max(0, Math.min(0.85, time.value * 6, (0.55 - time.value) * 5)),
    transform: [
      { rotate: `${angle}deg` },
      { scaleX: 1 - Math.pow(1 - Math.min(1, time.value * 2), 3) },
    ],
  }));
  return <Animated.View style={[styles.beam, { width: diameter / 2 }, beam]} />;
}
