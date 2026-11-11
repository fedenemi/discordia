import { DirectMessagesEntry } from '../directMessages/DirectSession';
import { NotificationCenterEntry } from '../notifications/ConnectedNotificationCenter';
import Animated from 'react-native-reanimated';
import { useRailTransform } from './railMotion';
import { useRefreshAfterFirstFocus } from './useRefreshAfterFirstFocus';
import { useState } from 'react';
import { Image, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import {
  hasPendingServerMention,
  serverInitials,
  useOwnProfile,
  useServerMetadataScopes,
  type AuthenticatedUser,
  type ProfileReader,
  type useServerList,
  type useServerUnreadSnapshots,
} from '@discordia/shared';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { DashboardReveal } from './DashboardReveal';
import { styles } from './serverRail.styles';
import type { useServerRail } from './useServerRail';

type Props = {
  rail: ReturnType<typeof useServerRail>;
  list: Omit<ReturnType<typeof useServerList>, 'remove'>;
  unread: ReturnType<typeof useServerUnreadSnapshots>;
  user: AuthenticatedUser;
  reader?: ProfileReader;
  selected?: string;
  open: (id: string) => void;
  create: () => void;
  profile: () => void;
  railWidth?: number;
};

function Portrait({
  name,
  uri,
  pressing = false,
}: {
  name: string;
  uri?: string | null;
  pressing?: boolean;
}) {
  const feedback = useRailTransform(pressing ? 0.92 : 1, 'scale', 120);
  const [failed, setFailed] = useState<string>();
  return (
    <Animated.View
      style={[styles.portrait, feedback]}
      importantForAccessibility="no-hide-descendants">
      {uri && uri !== failed ? (
        <Image source={{ uri }} style={styles.image} onError={() => setFailed(uri)} />
      ) : (
        <Text style={styles.initials}>{serverInitials(name)}</Text>
      )}
    </Animated.View>
  );
}

function RailServers({
  rail,
  list,
  unread,
  selected,
  open,
}: Pick<Props, 'rail' | 'list' | 'unread' | 'selected' | 'open'>) {
  useServerMetadataScopes(list.data.map(server => server.id));
  return (
    <ScrollView
      style={styles.list}
      contentContainerStyle={styles.items}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled>
      {list.loading && (
        <Text style={styles.feedback} accessibilityLiveRegion="polite">
          {rail.expanded ? 'Cargando servidores…' : '…'}
        </Text>
      )}
      {list.error && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Reintentar cargar servidores"
          style={styles.row}
          onPress={list.retry}>
          <Text style={styles.initials}>↻</Text>
          {rail.expanded && <Text style={styles.label}>Reintentar: {list.error}</Text>}
        </Pressable>
      )}
      {!list.loading && !list.error && !list.data.length && (
        <Text accessibilityLabel="Sin servidores" style={styles.feedback}>
          {rail.expanded ? 'Sin servidores' : '∅'}
        </Text>
      )}
      {list.data.map(server => {
        const hasMention = hasPendingServerMention(unread.snapshots[server.id]);
        return (
          <Pressable
            key={server.id}
            accessibilityRole="button"
            accessibilityLabel={`Ir a ${server.name}${
              hasMention
                ? ', menciones pendientes'
                : unread.snapshots[server.id]?.hasUnread
                  ? ', mensajes sin leer'
                  : ''
            }`}
            accessibilityState={{ selected: server.id === selected }}
            style={[
              styles.row,
              styles.serverCard,
              server.id === selected && styles.selected,
            ]}
            onPress={() => rail.select(server.id, () => open(server.id))}>
            <Portrait
              name={server.name}
              uri={server.iconUrl}
              pressing={rail.pressing === server.id}
            />
            {rail.expanded && <Text style={styles.label}>{server.name}</Text>}
            {hasMention ? (
              <View accessibilityLabel="Menciones pendientes" style={styles.mentionBadge}>
                <Text accessible={false} style={styles.mentionBadgeText}>
                  @
                </Text>
              </View>
            ) : unread.snapshots[server.id]?.hasUnread ? (
              <View style={styles.unread} />
            ) : null}
          </Pressable>
        );
      })}
      {list.nextCursor && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cargar más servidores"
          disabled={list.loadingMore}
          style={styles.row}
          onPress={() => void list.loadMore()}>
          <Text style={styles.initials}>•••</Text>
          {rail.expanded && (
            <Text style={styles.label}>
              {list.loadingMore ? 'Cargando…' : 'Cargar más'}
            </Text>
          )}
        </Pressable>
      )}
    </ScrollView>
  );
}

function RailAccount({
  user,
  rail,
  profile,
  reader,
}: Pick<Props, 'user' | 'rail' | 'profile' | 'reader'>) {
  const { state, retry } = useOwnProfile(reader);
  useRefreshAfterFirstFocus(retry);
  const { fontScale = 1 } = useWindowDimensions();
  const height = 56 * Math.max(1, fontScale);
  const name = state.status === 'ready' ? state.profile.displayName : user.displayName;
  const edit = () => {
    rail.close();
    profile();
  };
  return (
    <View style={[styles.account, { minHeight: height }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Mi perfil: ${name}`}
        style={[styles.row, { minHeight: height }, rail.expanded && { paddingRight: 48 }]}
        onPress={edit}>
        <Portrait
          name={name}
          uri={state.status === 'ready' ? state.profile.avatarUrl : undefined}
        />
        {rail.expanded && <Text style={styles.label}>{name}</Text>}
      </Pressable>
      {rail.expanded && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Editar perfil"
          style={[styles.edit, { top: (height - 48) / 2 }]}
          onPress={edit}>
          <Text style={styles.initials}>✎</Text>
        </Pressable>
      )}
    </View>
  );
}

function RailBackground({
  expanded,
  width,
  railWidth,
}: {
  expanded: boolean;
  width: number;
  railWidth: number;
}) {
  const slide = useRailTransform(expanded ? 0 : -(width - railWidth), 'translateX', 180);
  return (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={styles.background}>
      <Animated.View
        style={[styles.extension, { left: railWidth, width: width - railWidth }, slide]}
      />
      <View
        style={[styles.base, { width: railWidth, borderRightWidth: expanded ? 0 : 1 }]}
      />
    </View>
  );
}

export function ServerRail(props: Props) {
  const { rail, railWidth = 64 } = props;
  const { width } = useWindowDimensions();
  const expandedWidth = Math.min(344, width - 32);
  return (
    <>
      {rail.expanded && (
        <Pressable
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          style={[styles.backdrop, { left: railWidth }]}
          onPress={rail.close}
        />
      )}
      <View
        pointerEvents="box-none"
        style={[styles.panel, { width: expandedWidth }]}
        accessibilityViewIsModal={rail.expanded}
        {...rail.panHandlers}>
        <RailBackground
          expanded={rail.expanded}
          width={expandedWidth}
          railWidth={railWidth}
        />
        <DashboardReveal
          stage={0}
          style={[
            styles.container,
            {
              width: rail.expanded ? expandedWidth : railWidth,
              paddingLeft: (railWidth - 48) / 2,
              paddingRight: rail.expanded ? 12 : (railWidth - 48) / 2,
            },
          ]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              rail.expanded ? 'Contraer barra lateral' : 'Expandir barra lateral'
            }
            accessibilityState={{ expanded: rail.expanded }}
            style={styles.row}
            onPress={rail.expanded ? rail.close : rail.expand}>
            <Text style={styles.initials}>{rail.expanded ? '‹' : '›'}</Text>
            {rail.expanded && <Text style={styles.label}>Discordia</Text>}
          </Pressable>
          <DirectMessagesEntry expanded={rail.expanded} close={rail.close} />
          <NotificationCenterEntry expanded={rail.expanded} close={rail.close} />
          <RailServers {...props} />
          <View style={styles.footer}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Crear servidor"
              style={styles.row}
              onPress={() => {
                rail.close();
                props.create();
              }}>
              <Text style={[styles.initials, styles.create]}>+</Text>
              {rail.expanded && <Text style={styles.label}>Crear servidor</Text>}
            </Pressable>
            <RailAccount {...props} />
          </View>
        </DashboardReveal>
      </View>
    </>
  );
}
