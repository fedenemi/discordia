/** Screen-facing server data. Gateway transport remains a separate integration. */
export type ServerSummary = Readonly<{
  id: string;
  name: string;
  iconUrl?: string;
}>;
export type ChannelKind = 'text' | 'voice';
export type ServerChannel = Readonly<{
  id: string;
  name: string;
  kind: ChannelKind;
}>;
export type CreateChannelInput = Readonly<{
  name: string;
  kind: ChannelKind;
}>;
export type ServerDetail = ServerSummary &
  Readonly<{
    channels: readonly ServerChannel[];
    canCreateChannels: boolean;
  }>;

export type ServersAdapter = Readonly<{
  list(): Promise<readonly ServerSummary[]>;
  open(id: string): Promise<ServerDetail>;
  create(name: string): Promise<ServerDetail>;
  createChannel(
    serverId: string,
    input: CreateChannelInput,
  ): Promise<ServerChannel>;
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

/** Mirrors the pending Servers channel-name contract without adding categories. */
export function validateChannelName(value: string): string | undefined {
  if (!value.trim()) return 'Ingresá un nombre para el canal.';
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

export function serverErrorMessage(error: unknown): string {
  return error instanceof ServerError
    ? error.message
    : 'No pudimos completar la operación. Intentá nuevamente.';
}
