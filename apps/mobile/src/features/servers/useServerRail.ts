import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, PanResponder } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useMotionPreference } from '../../components/ui/motion';

/** The rail owns only gesture/feedback state. Vertical movement never claims the
 * responder, so list scrolling and direct icon taps keep their native owners.
 * Accepted navigation is bounded and retired on route blur or session replacement. */
export function useServerRail(routeKey: string) {
  const [expanded, setExpanded] = useState(false);
  const [pressing, setPressing] = useState<string>();
  const reduced = useMotionPreference();
  const pending = useRef<(() => void) | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const close = useCallback(() => setExpanded(false), []);
  const finish = useCallback(() => {
    const action = pending.current;
    pending.current = undefined;
    clearTimeout(timer.current);
    setPressing(undefined);
    close();
    action?.();
  }, [close]);
  useEffect(() => {
    if (reduced && pending.current) finish();
  }, [reduced, finish]);
  useFocusEffect(
    useCallback(
      () => () => {
        clearTimeout(timer.current);
        pending.current = undefined;
        close();
        setPressing(undefined);
      },
      [close],
    ),
  );
  const [scope, setScope] = useState(routeKey);
  if (scope !== routeKey) {
    setScope(routeKey);
    setExpanded(false);
    setPressing(undefined);
  }
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      pending.current = undefined;
    },
    [routeKey],
  );
  useEffect(() => {
    if (!expanded) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => back.remove();
  }, [expanded, close]);
  const [responder] = useState(() => {
    let axis: 'vertical' | 'horizontal' | undefined;
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: () => {
        axis = undefined;
        return false;
      },
      onMoveShouldSetPanResponderCapture: (_event, { dx, dy }) => {
        if (axis === 'vertical') return false;
        if (Math.abs(dy) > 12 && Math.abs(dx) <= Math.abs(dy) * 1.5) axis = 'vertical';
        if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5) axis = 'horizontal';
        return axis === 'horizontal';
      },
      onPanResponderRelease: (_event, { dx }) => {
        if (dx > 48) setExpanded(true);
        if (dx < -48) setExpanded(false);
      },
      onPanResponderTerminationRequest: () => true,
    });
  });
  function select(id: string, action: () => void) {
    if (pending.current) return;
    pending.current = action;
    setPressing(id);
    if (reduced) return finish();
    timer.current = setTimeout(() => {
      close();
      timer.current = setTimeout(finish, 180);
    }, 120);
  }
  return {
    expanded,
    pressing,
    close,
    select,
    expand: () => setExpanded(true),
    panHandlers: responder.panHandlers,
  };
}
