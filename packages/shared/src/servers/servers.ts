import type { NavigationLiveAdapter } from './navigationLive';
import type { MembershipAdapter } from './membership';
import type { ServerDeletionAdapter } from './serverDeletion';
import type { ServerSettingsAdapter } from './settings';
import type { ForbiddenWordsAdapter } from './forbiddenWords';
import type { CustomEmojisAdapter } from './customEmojis';
import type { ServerMetricsAdapter } from './serverMetrics';
import type { SettingsLiveAdapter } from './settingsLive';

/** Screen-facing server data. Gateway transport remains a separate integration. */
export type ServerSummary = Readonly<{
  id: string;
  name: string;
  /** Current membership incarnation authorized by Servers as the owner. */
  ownerMembershipId: string;
  iconUrl?: string;
  bannerUrl?: string;
  settingsVersion?: string;
}>;
export type ServerPage = Readonly<{
  servers: readonly ServerSummary[];
  nextCursor: string | null;
}>;
export type ChannelKind = 'text' | 'voice';
export type ServerCategory = Readonly<{
  id: string;
  name: string;
  position: number;
}>;
export type ServerChannel = Readonly<{
  id: string;
  name: string;
  kind: ChannelKind;
  topic?: string;
  categoryId?: string;
  position: number;
  version: number;
  /**
   * Presentation only: `false` disables the composer. Absent means the member
   * may write; Communications still checks every send.
   */
  canSendMessages?: boolean;
}>;
export type ServerDetail = ServerSummary &
  Readonly<{
    orderVersion: string;
    categories: readonly ServerCategory[];
    channels: readonly ServerChannel[];
    /** A current UI hint; Servers rechecks permission when deletion is requested. */
    canDeleteChannels?: boolean;
    /** Presentation only; Communications checks current authority on every deletion. */
    canManageMessages?: boolean;
    /** When this member's active mute in the server ends; absent when not muted. */
    muteExpiresAt?: string;
    /** Presentation hint; Servers checks current moderation authority. */
    canManageForbiddenWords?: boolean;
    /** Presentation only; Servers rechecks current authority and target hierarchy. */
    canBanMembers?: boolean;
    canManageServerSettings?: boolean;
    canViewMetrics?: boolean;
    /** Presentation only; Servers checks current authority and each edit's ceiling. */
    canManageChannelPermissions?: boolean;
  }>;

export type ServerIconUpload =
  | Readonly<{
      kind: 'web';
      data: Blob;
      fileName: string;
      mimeType: string;
      size: number;
    }>
  | Readonly<{
      kind: 'native';
      uri: string;
      fileName: string;
      mimeType: string;
      size: number;
    }>;

export type CreateServerInput = Readonly<{
  name: string;
  requestId: string;
  icon?: ServerIconUpload;
}>;

export const MAX_SERVER_ICON_BYTES = 5 * 1024 * 1024;
const SERVER_ICON_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

/** Create a client id for one logical command, not for each retry. */
export function createServerRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  const hex = (length: number) =>
    Array.from({ length }, () =>
      Math.floor(Math.random() * 16).toString(16),
    ).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${(
    8 + Math.floor(Math.random() * 4)
  ).toString(16)}${hex(3)}-${hex(12)}`;
}

export type CreateChannelInput = Readonly<{
  name: string;
  kind: ChannelKind;
  topic?: string;
  categoryId?: string;
}>;

export type UpdateChannelInput = Readonly<{
  name?: string;
  topic?: string;
  version: number;
}>;

export type NavigationOrderMove =
  | Readonly<{
      resourceType: 'category';
      resourceId: string;
      position: number;
    }>
  | Readonly<{
      resourceType: 'channel';
      resourceId: string;
      categoryId: string | null;
      position: number;
    }>;

export type ReorderNavigationInput = NavigationOrderMove &
  Readonly<{ orderVersion: string }>;

export type ReorderNavigationResult = Readonly<{
  resourceType: 'category' | 'channel';
  resourceId: string;
  categoryId: string | null;
  position: number;
  orderVersion: string;
}>;

export type ServersAdapter = Readonly<{
  deletion?: ServerDeletionAdapter;
  membership?: MembershipAdapter;
  navigationLive?: NavigationLiveAdapter;
  settings?: ServerSettingsAdapter;
  forbiddenWords?: ForbiddenWordsAdapter;
  customEmojis?: CustomEmojisAdapter;
  metrics?: ServerMetricsAdapter;
  settingsLive?: SettingsLiveAdapter;
  list(cursor?: string | null): Promise<ServerPage>;
  open(id: string, signal?: AbortSignal): Promise<ServerDetail>;
  /** Creation confirms identity; open reads authoritative navigation separately. */
  create(input: CreateServerInput): Promise<ServerSummary>;
  createCategory(serverId: string, name: string): Promise<ServerCategory>;
  createChannel(
    serverId: string,
    input: CreateChannelInput,
  ): Promise<ServerChannel>;
  updateChannel(
    serverId: string,
    channelId: string,
    input: UpdateChannelInput,
  ): Promise<ServerChannel>;
  moveChannel(
    serverId: string,
    channelId: string,
    categoryId: string | null,
    version: number,
  ): Promise<ServerChannel>;
  reorderNavigation(
    serverId: string,
    input: ReorderNavigationInput,
  ): Promise<ReorderNavigationResult>;
  deleteChannel(
    serverId: string,
    channelId: string,
    confirmName: string,
  ): Promise<void>;
}>;

const MAX_SIGNED_BIGINT = 9_223_372_036_854_775_807n;

/** Keep the Servers ordering token exact instead of coercing it to a JS number. */
export function isNavigationOrderVersion(value: string): boolean {
  return /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= MAX_SIGNED_BIGINT;
}

export class ServerError extends Error {
  constructor(
    message: string,
    public readonly outcomeUncertain = false,
    public readonly accessDenied = false,
  ) {
    super(message);
    this.name = 'ServerError';
  }
}

/** Mirrors the existing Servers name contract, including Unicode code points. */
export function validateServerName(value: string): string | undefined {
  if (!value.trim()) return 'Ingresá un nombre para el servidor.';
  if ([...value].length > 100)
    return 'El nombre puede tener hasta 100 caracteres.';
  if (/[^\S ]|[\p{C}\p{Zl}\p{Zp}]/u.test(value.trim())) {
    return 'Usá un nombre sin saltos de línea ni caracteres de control.';
  }
  return undefined;
}

/** Mirror the published upload limits before an image crosses the gateway. */
export function validateServerIcon(icon: ServerIconUpload): string | undefined {
  if (!SERVER_ICON_MIME_TYPES.has(icon.mimeType.trim().toLowerCase())) {
    return 'Elegí una imagen JPEG, PNG o WebP.';
  }
  if (!Number.isSafeInteger(icon.size) || icon.size <= 0) {
    return 'No pudimos leer el tamaño de la imagen.';
  }
  if (icon.size > MAX_SERVER_ICON_BYTES) {
    return 'La imagen no puede superar 5 MiB.';
  }
  return undefined;
}

export function serverInitials(name: string): string {
  return [...name.trim()].slice(0, 2).join('').toLocaleUpperCase('es-AR');
}

/** Mirrors the category contract while retaining the member's visible casing. */
export function validateCategoryName(value: string): string | undefined {
  if (!value.trim()) return 'Ingresá un nombre para la categoría.';
  if ([...value].length > 100)
    return 'El nombre puede tener hasta 100 caracteres.';
  if (/[^\S ]|[\p{C}\p{Zl}\p{Zp}]/u.test(value.trim())) {
    return 'Usá un nombre sin saltos de línea ni caracteres de control.';
  }
  return undefined;
}

export function normalizeCategoryName(value: string): string {
  return value.trim();
}

/** Mirrors the DIS-121 channel metadata contract before transport. */
export function validateChannelName(value: string): string | undefined {
  if (!value.trim()) return 'Ingresá un nombre para el canal.';
  if ([...value].length > 100)
    return 'El nombre puede tener hasta 100 caracteres.';
  if (/[^\S ]|[\p{C}\p{Zl}\p{Zp}]/u.test(value.trim())) {
    return 'Usá un nombre sin saltos de línea ni caracteres de control.';
  }
  return undefined;
}

export function validateChannelTopic(value: string): string | undefined {
  if ([...value].length > 1024)
    return 'El tema puede tener hasta 1024 caracteres.';
  const withoutNewlines = value.replaceAll('\n', '');
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(withoutNewlines)) {
    return 'Usá un tema sin tabulaciones ni caracteres de control.';
  }
  return undefined;
}

export function normalizeChannelInput(
  input: CreateChannelInput,
): CreateChannelInput {
  const topic = input.topic?.trim() ?? '';
  return {
    name: input.name.trim().toLowerCase(),
    kind: input.kind,
    ...(topic ? { topic } : {}),
    ...(input.categoryId ? { categoryId: input.categoryId } : {}),
  };
}

export function normalizeUpdateChannelInput(
  input: UpdateChannelInput,
): UpdateChannelInput {
  return {
    ...(input.name !== undefined
      ? { name: input.name.trim().toLowerCase() }
      : {}),
    ...(input.topic !== undefined ? { topic: input.topic.trim() } : {}),
    version: input.version,
  };
}

export function serverErrorMessage(error: unknown): string {
  return error instanceof ServerError
    ? error.message
    : 'No pudimos completar la operación. Intentá nuevamente.';
}
