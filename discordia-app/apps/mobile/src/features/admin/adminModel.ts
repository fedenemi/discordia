import {
  bannerCropZoomLimit,
  bannerRatioBounds,
  serverBannerCrop,
  type BannerCrop,
  type MetricDay,
  type RolePermission,
} from '@discordia/shared';

/** Every permission, in the order the editor lists them. */
export const PERMISSION_ORDER = [
  'administrator',
  'manage_roles',
  'manage_channels',
  'manage_messages',
  'manage_emojis',
  'ban_members',
  'create_invites',
  'view_channels',
  'send_messages',
  'mention_everyone',
  'add_reactions',
  'connect_voice',
  'speak',
] as const satisfies readonly RolePermission[];

/** Spanish names for the permission vocabulary Servers owns. */
export const PERMISSION_LABELS: Record<RolePermission, string> = {
  administrator: 'Administrador',
  view_channels: 'Ver canales',
  send_messages: 'Enviar mensajes',
  add_reactions: 'Agregar reacciones',
  mention_everyone: 'Mencionar a todos',
  manage_messages: 'Gestionar mensajes',
  manage_channels: 'Gestionar canales',
  manage_roles: 'Gestionar roles',
  manage_emojis: 'Gestionar emojis',
  create_invites: 'Crear invitaciones',
  ban_members: 'Sancionar miembros',
  connect_voice: 'Conectarse a voz',
  speak: 'Hablar',
};

/** Add or remove one permission, keeping the list free of duplicates. */
export function togglePermission(
  current: readonly RolePermission[],
  permission: RolePermission,
  granted: boolean,
): RolePermission[] {
  const rest = current.filter(item => item !== permission);
  return granted ? [...rest, permission] : rest;
}

export type ChartBar = Readonly<{
  date: string;
  /** Bar height as a fraction of the chart, 0–1; `null` when the day is unknown. */
  height: number | null;
  count: number | null;
}>;

/**
 * Scale daily counts to bar heights. Unknown days stay `null` so the chart can
 * draw a gap: a day without data is not a day with zero activity.
 */
export function chartBars(days: readonly MetricDay[]): ChartBar[] {
  const maximum = Math.max(1, ...days.map(day => day.count ?? 0));
  return days.map(day => ({
    date: day.date,
    count: day.count,
    height: day.count === null ? null : day.count / maximum,
  }));
}

/** Controls of the touch banner cropper, each a position between 0 and 1. */
export type CropControls = Readonly<{
  /** 0 is the widest allowed banner, 1 the tallest. */
  shape: number;
  /** 0 is no zoom, 1 the largest zoom the image allows. */
  zoom: number;
  x: number;
  y: number;
}>;

export const CENTERED_CROP: CropControls = { shape: 0.5, zoom: 0, x: 0.5, y: 0.5 };

export type CropPlan =
  | Readonly<{ ok: true; crop: BannerCrop; ratio: number }>
  | Readonly<{ ok: false; error: string }>;

/**
 * Turn the cropper's four sliders into the pixel rectangle to cut. The shared
 * helpers own the rules (aspect between 2:1 and 4:1, at least 960 × 320, never
 * enlarging); this only maps slider positions onto the ranges they allow, so a
 * slider can never produce a banner the server would refuse.
 */
export function planBannerCrop(
  width: number,
  height: number,
  controls: CropControls,
): CropPlan {
  try {
    const bounds = bannerRatioBounds(width, height);
    // Shape 0 is the widest banner, which is the largest ratio.
    const ratio = bounds.max - (bounds.max - bounds.min) * clamp(controls.shape);
    const limit = bannerCropZoomLimit(width, height, ratio);
    const zoom = 1 + (Math.max(1, limit) - 1) * clamp(controls.zoom);
    const crop = serverBannerCrop(
      width,
      height,
      ratio,
      zoom,
      clamp(controls.x),
      clamp(controls.y),
    );
    return { ok: true, crop, ratio };
  } catch (failure) {
    return {
      ok: false,
      error: failure instanceof Error ? failure.message : 'El recorte no es válido.',
    };
  }
}

function clamp(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

/** Durations offered for a temporary mute, in minutes. */
export const MUTE_DURATIONS = [
  { value: '10', label: '10 min' },
  { value: '60', label: '1 hora' },
  { value: '1440', label: '1 día' },
  { value: '10080', label: '7 días' },
] as const;

const dateTime = new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short',
  timeStyle: 'short',
});

/** Short local date and time for list rows; empty for a missing value. */
export function shortDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const time = Date.parse(iso);
  return Number.isFinite(time) ? dateTime.format(new Date(time)) : '';
}

/** The three states a channel can give one permission of one role. */
export const OVERRIDE_CHOICES = [
  { value: 'inherit', label: 'Heredar' },
  { value: 'allow', label: 'Permitir' },
  { value: 'deny', label: 'Negar' },
] as const;

/** Server ids per user whose deletion was requested from this device. */
export type DeletionReferences = Readonly<Record<string, readonly string[]>>;

/** Parse the stored references; anything malformed reads as "none saved". */
export function parseDeletionReferences(raw: string | null): DeletionReferences {
  try {
    const value: unknown = JSON.parse(raw ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const entries = Object.entries(value).filter(
      ([, ids]) => Array.isArray(ids) && ids.every(id => typeof id === 'string'),
    );
    return Object.fromEntries(entries) as DeletionReferences;
  } catch {
    return {};
  }
}

/** Add or remove one server for one user; a user left without ids is dropped. */
export function withDeletionReference(
  all: DeletionReferences,
  userId: string,
  serverId: string,
  present: boolean,
): DeletionReferences {
  const kept = (all[userId] ?? []).filter(id => id !== serverId);
  const ids = present ? [...kept, serverId] : kept;
  const { [userId]: _removed, ...rest } = all;
  return ids.length ? { ...rest, [userId]: ids } : rest;
}
