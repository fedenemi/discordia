/** Screen-facing server data. Gateway transport remains a separate integration. */
export type ServerSummary = Readonly<{
  id: string;
  name: string;
  iconUrl?: string;
}>;
export type ServerPage = Readonly<{
  servers: readonly ServerSummary[];
  nextCursor: string | null;
}>;
export type ChannelKind = 'text' | 'voice';
export type ServerCategory = Readonly<{
  id: string;
  name: string;
}>;
export type ServerChannel = Readonly<{
  id: string;
  name: string;
  kind: ChannelKind;
  topic?: string;
  categoryId?: string;
  version: number;
}>;
export type ServerDetail = ServerSummary &
  Readonly<{
    categories: readonly ServerCategory[];
    channels: readonly ServerChannel[];
    /** A current UI hint; Servers rechecks permission when deletion is requested. */
    canDeleteChannels?: boolean;
    /** A current UI hint; Servers rechecks moderation authority for every command. */
    canModerateMembers?: boolean;
  }>;

export type CurrentMemberMute = Readonly<{ id: string; expiresAt: string }>;
export type ModeratableMember = Readonly<{
  membershipId: string;
  displayName: string;
  currentMute: CurrentMemberMute | null;
}>;
export type ModeratableMemberPage = Readonly<{
  members: readonly ModeratableMember[];
  nextCursor: string | null;
}>;
export type ApplyMemberMuteInput = Readonly<{
  requestId: string;
  expiresAt: string;
  reason?: string;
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

/** Create a client id for one logical server creation, not for each retry. */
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

export type ServersAdapter = Readonly<{
  list(cursor?: string | null): Promise<ServerPage>;
  open(id: string): Promise<ServerDetail>;
  create(input: CreateServerInput): Promise<ServerDetail>;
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
  deleteChannel(
    serverId: string,
    channelId: string,
    confirmName: string,
  ): Promise<void>;
  listModeratableMembers?(
    serverId: string,
    cursor?: string | null,
  ): Promise<ModeratableMemberPage>;
  applyMemberMute?(
    serverId: string,
    membershipId: string,
    input: ApplyMemberMuteInput,
  ): Promise<CurrentMemberMute & Readonly<{ membershipId: string }>>;
  revokeMemberMute?(
    serverId: string,
    membershipId: string,
    muteId: string,
  ): Promise<void>;
}>;

export class ServerError extends Error {
  constructor(
    message: string,
    public readonly outcomeUncertain = false,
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
