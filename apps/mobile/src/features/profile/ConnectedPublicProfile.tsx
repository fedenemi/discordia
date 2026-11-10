import {
  createContext,
  useContext,
  useEffect,
  useState,
  type PropsWithChildren,
} from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  useAuthSession,
  usePresence,
  usePublicProfile,
  type PublicProfileAdapter,
  type PublicProfileModel,
  type PresenceStatus,
} from '@discordia/shared';
import { MotionModal } from '../../components/ui/MotionModal';
import { PublicProfile } from './PublicProfile';
import { styles } from './publicProfileStyles';

const Context = createContext<((target: string) => void) | null>(null);
type Selection = {
  target: string;
  userId: string;
  sessionId: string;
  routeKey: string | undefined;
};
/** Root-owned transport and optional triggers preserve isolated callers. Native
 * backgrounding retires reads immediately; returning obtains fresh owner data. */
export function PublicProfileProvider({
  adapter,
  children,
  routeKey,
}: PropsWithChildren<{ adapter: PublicProfileAdapter; routeKey?: string }>) {
  const { session } = useAuthSession();
  const [selection, select] = useState<Selection | null>(null);
  const [active, setActive] = useState(AppState.currentState === 'active');
  // Retire just this dialog on navigation, preserving root session/call children.
  if (selection && selection.routeKey !== routeKey) select(null);
  const target =
    selection &&
    selection.routeKey === routeKey &&
    selection.userId === session?.identity.userId &&
    selection.sessionId === session?.identity.sessionId
      ? selection.target
      : null;
  const model = usePublicProfile(adapter, target, active);
  const presence = usePresence(
    model.status === 'ready' && model.profile ? [model.profile.userId] : [],
  );
  useEffect(() => {
    const listener = AppState.addEventListener('change', state =>
      setActive(state === 'active'),
    );
    return () => listener.remove();
  }, []);
  const close = () => select(null);
  const open = (target: string) => {
    if (session)
      select({
        target,
        routeKey,
        userId: session.identity.userId,
        sessionId: session.identity.sessionId,
      });
  };
  return (
    <Context.Provider value={open}>
      {children}
      {target && (
        <ProfileModal
          model={model}
          close={close}
          presenceStatus={presence.statuses.get(target)}
        />
      )}
    </Context.Provider>
  );
}
function ProfileModal({
  model,
  close,
  presenceStatus,
}: {
  model: PublicProfileModel;
  close(): void;
  presenceStatus?: PresenceStatus;
}) {
  const insets = useSafeAreaInsets();
  return (
    <MotionModal visible onRequestClose={close}>
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <PublicProfile model={model} onClose={close} presenceStatus={presenceStatus} />
      </View>
    </MotionModal>
  );
}
export function PublicProfileTrigger({
  userId,
  label,
  children,
}: PropsWithChildren<{ userId: string; label: string }>) {
  const open = useContext(Context);
  if (!open)
    return typeof children === 'string' ? (
      <Text style={styles.text}>{children}</Text>
    ) : (
      <>{children}</>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => open(userId)}
      style={styles.trigger}>
      {typeof children === 'string' ? (
        <Text style={styles.text}>{children}</Text>
      ) : (
        children
      )}
    </Pressable>
  );
}
