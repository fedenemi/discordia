import { useOptionalPresenceSession, type PresenceSession } from '@discordia/shared';
import type { PropsWithChildren } from 'react';
import { AppState, StyleSheet, View } from 'react-native';

/** Android has no background presence service. Closing this lease leaves other
 * sessions untouched; returning starts a fresh lease and observation baseline.
 */
export function bindMobilePresenceLifecycle(owner: PresenceSession) {
  const change = (state: string) => {
    owner.setForeground(state === 'active');
    if (state === 'active') owner.resume();
    else owner.suspend();
  };
  change(AppState.currentState);
  const subscription = AppState.addEventListener('change', change);
  return () => subscription.remove();
}

/** Observe touches without claiming the responder or changing child gestures. */
export function MobilePresenceActivity({ children }: PropsWithChildren) {
  const owner = useOptionalPresenceSession();
  return (
    <View
      style={styles.root}
      onTouchStart={owner?.recordActivity}
      onTouchMove={owner?.recordActivity}>
      {children}
    </View>
  );
}
const styles = StyleSheet.create({ root: { flex: 1 } });
