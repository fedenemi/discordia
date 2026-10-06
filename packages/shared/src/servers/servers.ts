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
  }>;

export type CreateChannelInput = Readonly<{
  name: string;
  kind: ChannelKind;
  topic?: string;
  categoryId?: string;
}>;

export type ServersAdapter = Readonly<{
  list(cursor?: string | null): Promise<ServerPage>;
  open(id: string): Promise<ServerDetail>;
  create(name: string): Promise<ServerDetail>;
  createCategory(serverId: string, name: string): Promise<ServerCategory>;
  createChannel(
    serverId: string,
    input: CreateChannelInput,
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
}>;

export class ServerError extends Error {}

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

export function serverErrorMessage(error: unknown): string {
  return error instanceof ServerError
    ? error.message
    : 'No pudimos completar la operación. Intentá nuevamente.';
}
