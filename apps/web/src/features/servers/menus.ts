import type {
  NavigationOrderMove,
  NotificationMode,
  ServerChannel,
  ServerDetail,
  ServerUnreadSnapshot,
  useNotificationMutes,
} from '@discordia/shared';

import type { MenuItem } from '../../design/overlays';
import type { ListCategory } from '../../shell/ChannelList';
import {
  categoryMove,
  channelMove,
  currentMode,
  NOTIFICATION_MODE_LABELS,
} from './navigation';

export type ServerDialog =
  | { kind: 'create-channel'; categoryId: string | null }
  | { kind: 'create-category' }
  | { kind: 'edit-channel'; channel: ServerChannel }
  | { kind: 'delete-channel'; channel: ServerChannel }
  | { kind: 'leave' }
  | { kind: 'settings' }
  | { kind: 'channel-permissions'; channel: ServerChannel };

type Mutes = ReturnType<typeof useNotificationMutes>;

export type MenuContext = {
  detail: ServerDetail;
  categories: readonly ListCategory[];
  snapshot: ServerUnreadSnapshot | undefined;
  mutes: Mutes;
  openDialog: (dialog: ServerDialog) => void;
  reorder: (move: NavigationOrderMove) => void;
  markAllRead: () => void;
};

const MODES: readonly NotificationMode[] = ['all', 'mentions', 'none'];

/**
 * Mute and notification-mode entries for a channel, or for the whole server
 * when `channelId` is omitted. A channel can also drop its own mode and follow
 * the server again.
 */
export function notificationItems(
  { mutes, snapshot }: Pick<MenuContext, 'mutes' | 'snapshot'>,
  channelId?: string,
): MenuItem[] {
  const alert = snapshot?.alertState;
  const muted = channelId
    ? alert?.mutedChannelIds.includes(channelId) === true
    : alert?.serverMuted === true;
  const scope = channelId ? 'canal' : 'servidor';
  const mode = currentMode(snapshot, channelId);
  const overridden =
    !!channelId && alert?.preferences?.channels[channelId] !== undefined;
  const modesOff = !mutes.preferencesAvailable || mutes.pending;
  const items: MenuItem[] = [
    {
      label: muted ? `Dejar de silenciar ${scope}` : `Silenciar ${scope}`,
      disabled: !mutes.available || mutes.pending,
      onSelect: () => void mutes.setMuted(channelId, !muted),
    },
    ...MODES.map((option) => ({
      label: `Notificar: ${NOTIFICATION_MODE_LABELS[option]}`,
      checked: channelId ? overridden && mode === option : mode === option,
      disabled: modesOff,
      onSelect: () => void mutes.setPreference(channelId, option),
    })),
  ];
  if (channelId) {
    items.push({
      label: 'Notificar: igual que el servidor',
      checked: !overridden,
      disabled: modesOff,
      onSelect: () => void mutes.setPreference(channelId, null),
    });
  }
  return items;
}

/** Entries for the server title menu. */
export function serverItems(context: MenuContext): MenuItem[] {
  const { openDialog } = context;
  return [
    {
      label: 'Crear canal',
      onSelect: () => openDialog({ kind: 'create-channel', categoryId: null }),
    },
    {
      label: 'Crear categoría',
      onSelect: () => openDialog({ kind: 'create-category' }),
    },
    {
      label: 'Configuración del servidor',
      onSelect: () => openDialog({ kind: 'settings' }),
    },
    ...notificationItems(context),
    { label: 'Marcar todo como leído', onSelect: context.markAllRead },
    {
      label: 'Salir del servidor',
      danger: true,
      onSelect: () => openDialog({ kind: 'leave' }),
    },
  ];
}

function moveItems(context: MenuContext, channel: ServerChannel): MenuItem[] {
  const { categories, reorder } = context;
  const categoryId = channel.categoryId ?? null;
  const group = categories.find((category) => category.id === categoryId);
  const index = group?.channels.findIndex((item) => item.id === channel.id);
  if (!group || index === undefined || index < 0) return [];
  const step = (label: string, target: number): MenuItem => {
    const move = channelMove(categories, channel.id, categoryId, target);
    return {
      label,
      disabled: !move || target < 0 || target > group.channels.length,
      onSelect: () => move && reorder(move),
    };
  };
  const elsewhere = categories
    .filter((category) => category.id !== categoryId)
    .map((category) => ({
      label: `Mover a ${category.name}`,
      onSelect: () =>
        reorder({
          resourceType: 'channel',
          resourceId: channel.id,
          categoryId: category.id,
          position: category.channels.length,
        }),
    }));
  // Moving down by one means landing after the next row, hence index + 2.
  return [
    step('Mover arriba', index - 1),
    step('Mover abajo', index + 2),
    ...elsewhere,
  ];
}

/** Entries for a channel's context menu. */
export function channelItems(
  context: MenuContext,
  channelId: string,
): MenuItem[] {
  const channel = context.detail.channels.find((item) => item.id === channelId);
  if (!channel) return [];
  const items: MenuItem[] = [
    {
      label: 'Editar canal',
      onSelect: () => context.openDialog({ kind: 'edit-channel', channel }),
    },
    {
      label: 'Permisos del canal',
      onSelect: () =>
        context.openDialog({ kind: 'channel-permissions', channel }),
    },
    ...moveItems(context, channel),
    ...notificationItems(context, channel.id),
  ];
  // The hint may be stale; Servers still authorises the deletion itself.
  if (context.detail.canDeleteChannels !== false) {
    items.push({
      label: 'Eliminar canal',
      danger: true,
      onSelect: () => context.openDialog({ kind: 'delete-channel', channel }),
    });
  }
  return items;
}

/** Entries for a category header's context menu. */
export function categoryItems(
  context: MenuContext,
  category: ListCategory,
): MenuItem[] {
  const items: MenuItem[] = [
    {
      label: 'Crear canal acá',
      onSelect: () =>
        context.openDialog({ kind: 'create-channel', categoryId: category.id }),
    },
  ];
  if (category.id === null) return items;
  const id = category.id;
  const step = (label: string, direction: 1 | -1): MenuItem => {
    const move = categoryMove(context.categories, id, direction);
    return {
      label,
      disabled: !move,
      onSelect: () => move && context.reorder(move),
    };
  };
  return [
    ...items,
    step('Mover categoría arriba', -1),
    step('Mover categoría abajo', 1),
  ];
}
