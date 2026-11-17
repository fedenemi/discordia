import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, BackHandler, Pressable, Text } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  createGatewayNotificationHistoryAdapter,
  useLiveHistoryRefresh,
  useNotificationHistory,
  useOptionalDirectSession,
  type NotificationHistoryItem,
} from '@discordia/shared';
import { loadMobileConfig } from '../../core/config';
import { MobilePushSettings } from './MobilePushSettings';
import { NotificationCenter } from './NotificationCenter';
import { openDirect } from '../directMessages/DirectSession';

export function NotificationCenterEntry({
  expanded,
  close,
}: {
  expanded: boolean;
  close: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Centro de notificaciones"
      onPress={() => {
        close();
        router.replace({
          pathname: '/home',
          params: { view: 'notifications', server: undefined, channel: undefined },
        });
      }}
      style={{ minWidth: 48, minHeight: 48, justifyContent: 'center' }}>
      <Text
        numberOfLines={2}
        style={{
          color: '#fff',
          fontSize: expanded ? 14 : 10,
          textAlign: 'center',
          fontWeight: '700',
          maxWidth: expanded ? undefined : 64,
        }}>
        Notificaciones
      </Text>
    </Pressable>
  );
}

function useForeground() {
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state =>
      setActive(state === 'active'),
    );
    return () => subscription.remove();
  }, []);
  return active;
}

/** Native foreground/back behavior stays here; Shared retires the request and source cursors. */
export function ConnectedNotificationCenter({
  topInset,
  navigationExpanded = false,
}: {
  topInset: number;
  navigationExpanded?: boolean;
}) {
  const adapter = useMemo(
    () => createGatewayNotificationHistoryAdapter(loadMobileConfig()),
    [],
  );
  const active = useForeground();
  const history = useNotificationHistory(adapter, active);
  // A live refresh replaces the list with its first page, so it waits while the
  // user is reading older entries and resumes on their next manual refresh.
  const [browsingOlder, setBrowsingOlder] = useState(false);
  useLiveHistoryRefresh(history, active && !browsingOlder);
  const model = {
    ...history,
    refresh: () => {
      setBrowsingOlder(false);
      history.refresh();
    },
    loadMore: () => {
      setBrowsingOlder(true);
      history.loadMore();
    },
  };
  const direct = useOptionalDirectSession();
  useFocusEffect(
    useCallback(() => {
      if (navigationExpanded) return;
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        router.replace('/home');
        return true;
      });
      return () => subscription.remove();
    }, [navigationExpanded]),
  );
  const open = (item: NotificationHistoryItem) => {
    if (item.kind === 'mention')
      router.replace({
        pathname: '/home',
        params: { server: item.serverId, channel: item.channelId, view: undefined },
      });
    else {
      direct?.select({ userId: item.authorId, name: 'Usuario' });
      openDirect();
    }
  };
  return (
    <NotificationCenter
      model={model}
      onOpen={open}
      topInset={topInset}
      browsingOlder={browsingOlder}
      settings={<MobilePushSettings />}
    />
  );
}
