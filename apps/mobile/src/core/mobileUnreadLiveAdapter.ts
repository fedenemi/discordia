import { randomUUID } from 'expo-crypto';
import { AppState } from 'react-native';
import {
  createGatewayUnreadLiveAdapter,
  type NotificationSessionState,
} from '@discordia/shared';
import { loadMobileConfig } from './config';
import { openNativeSocket } from './mobileChannelMessagesAdapter';

type LifecycleOwner = Pick<NotificationSessionState, 'suspend' | 'resume'>;

const { apiBaseUrl } = loadMobileConfig();
export const mobileUnreadLiveAdapter = createGatewayUnreadLiveAdapter(
  apiBaseUrl,
  openNativeSocket,
  randomUUID,
);

export function bindMobileUnreadLifecycle(owner: LifecycleOwner) {
  const initialState = AppState.currentState;
  if (initialState !== 'active') owner.suspend();
  const subscription = AppState.addEventListener('change', state => {
    if (state === 'active') owner.resume();
    else owner.suspend();
  });
  return () => subscription.remove();
}
