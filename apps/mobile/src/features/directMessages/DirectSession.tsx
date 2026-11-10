import { useCallback } from 'react';
import { AppState, BackHandler, Pressable, Text } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  useAuthSession,
  useDirectMessages,
  useOptionalDirectSession,
  type DirectRecipient,
  type DirectSession,
} from '@discordia/shared';
import { ServerButton } from '../servers/ServerControls';
import { DirectMessages } from './DirectMessages';
export function bindMobileDirectLifecycle(owner: DirectSession) {
  if (AppState.currentState !== 'active') owner.suspend();
  const subscription = AppState.addEventListener('change', state =>
    state === 'active' ? owner.resume() : owner.suspend(),
  );
  return () => subscription.remove();
}
export function openDirect() {
  router.replace({
    pathname: '/home',
    params: { view: 'direct', server: undefined, channel: undefined },
  });
}
export function DirectMessagesEntry({
  expanded,
  close,
}: {
  expanded: boolean;
  close: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Mensajes directos"
      onPress={() => {
        close();
        openDirect();
      }}
      style={{ minWidth: 48, minHeight: 48, justifyContent: 'center' }}>
      <Text
        style={{
          color: '#fff',
          fontSize: expanded ? 14 : 10,
          textAlign: 'center',
          fontWeight: '700',
        }}>
        {expanded ? 'Mensajes directos' : 'Mensajes\ndirectos'}
      </Text>
    </Pressable>
  );
}
export function DirectMessageAction({
  recipient,
  label = 'Enviar mensaje',
}: {
  recipient: DirectRecipient;
  label?: string;
}) {
  const owner = useOptionalDirectSession();
  const { session } = useAuthSession();
  return recipient.userId !== session?.identity.userId ? (
    <ServerButton
      title={label}
      disabled={!owner}
      onPress={() => {
        owner?.select(recipient);
        openDirect();
      }}
    />
  ) : null;
}
export function ConnectedDirectMessages({
  topInset,
  navigationExpanded = false,
  ownAvatarUrl,
}: {
  topInset: number;
  navigationExpanded?: boolean;
  ownAvatarUrl?: string | null;
}) {
  const owner = useOptionalDirectSession();
  return owner ? (
    <ActiveDirectMessages
      topInset={topInset}
      navigationExpanded={navigationExpanded}
      ownAvatarUrl={ownAvatarUrl}
    />
  ) : (
    <Text accessibilityRole="alert" style={{ color: '#fff', padding: 16 }}>
      No pudimos activar la sesión de mensajes directos. Cerrá sesión y volvé a ingresar.
    </Text>
  );
}
function ActiveDirectMessages({
  topInset,
  navigationExpanded,
  ownAvatarUrl,
}: {
  topInset: number;
  navigationExpanded: boolean;
  ownAvatarUrl?: string | null;
}) {
  const model = useDirectMessages();
  const { selected, back } = model;
  useFocusEffect(
    useCallback(() => {
      if (navigationExpanded) return;
      const listener = BackHandler.addEventListener('hardwareBackPress', () => {
        if (selected) back();
        else router.replace('/home');
        return true;
      });
      return () => listener.remove();
    }, [selected, back, navigationExpanded]),
  );
  return (
    <DirectMessages
      key={model.selected?.userId}
      model={model}
      topInset={topInset}
      ownAvatarUrl={ownAvatarUrl}
    />
  );
}
