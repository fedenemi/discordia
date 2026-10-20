import { validateServerIcon, type ServerIconUpload } from './servers';

export type ServerImageOperation =
  | Readonly<{ action: 'keep' }>
  | Readonly<{ action: 'remove' }>
  | Readonly<{ action: 'replace'; upload: ServerIconUpload }>;
export type ServerSettingsInput = Readonly<{
  settingsVersion: string;
  name?: string;
  icon?: ServerImageOperation;
  banner?: ServerImageOperation;
}>;
export type ServerSettings = Readonly<{
  serverId: string;
  name: string;
  iconUrl?: string;
  bannerUrl?: string;
  settingsVersion: string;
}>;
export type ServerSettingsAdapter = Readonly<{
  readSettings(serverId: string, signal?: AbortSignal): Promise<ServerSettings>;
  updateSettings(
    serverId: string,
    input: ServerSettingsInput,
    signal?: AbortSignal,
  ): Promise<ServerSettings>;
}>;
export type SettingsErrorCode =
  | 'validation'
  | 'denied'
  | 'unavailable'
  | 'conflict'
  | 'upload'
  | 'temporary'
  | 'uncertain';
/** Safe classifications preserve the distinction between denial and unknown commit outcome. */
export class ServerSettingsError extends Error {
  constructor(public readonly code: SettingsErrorCode) {
    const messages: Record<SettingsErrorCode, string> = {
      validation: 'Revisá los datos del servidor.',
      denied: 'Ya no tenés permiso para editar este servidor.',
      unavailable: 'Este servidor no está disponible.',
      conflict: 'La configuración cambió. Recargá antes de guardar.',
      upload: 'No pudimos subir la imagen. Tus cambios no se guardaron.',
      temporary: 'No pudimos actualizar la configuración. Intentá nuevamente.',
      uncertain:
        'No pudimos confirmar el guardado. Consultá el estado antes de volver a guardar.',
    };
    super(messages[code]);
    this.name = 'ServerSettingsError';
  }
}

export function isSettingsVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[1-9][0-9]{0,18}$/.test(value) &&
    BigInt(value) <= 9223372036854775807n
  );
}

// Python str.strip includes these separators, while JavaScript trim also removes
// FEFF (which Python rejects). Keep this policy local to the settings contract.
function pythonOuterSpace(character: string): boolean {
  const code = character.charCodeAt(0);
  return (
    (code >= 9 && code <= 13) ||
    (code >= 28 && code <= 32) ||
    (code >= 0x2000 && code <= 0x200a) ||
    [0x85, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000].includes(code)
  );
}
export function normalizeSettingsName(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && pythonOuterSpace(value[start])) start++;
  while (end > start && pythonOuterSpace(value[end - 1])) end--;
  return value.slice(start, end);
}
/** Match validation order: original code-point length/nulls precede Python whitespace stripping. */
export function validateSettingsName(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    !value.length ||
    [...value].length > 100 ||
    value.includes('\0')
  )
    return 'Usá un nombre de 1 a 100 caracteres.';
  const name = normalizeSettingsName(value);
  if (!name || /[\p{C}\p{Zl}\p{Zp}]|[^\S ]/u.test(name))
    return 'Usá un nombre con caracteres imprimibles.';
  return undefined;
}

/** Dimensions are platform-decoded feedback; Servers still validates actual uploaded bytes. */
export function validateServerBannerDimensions(
  width: number,
  height: number,
): string | undefined {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 960 ||
    height < 320 ||
    width * height > 16_000_000 ||
    width < 2 * height ||
    width > 4 * height
  )
    return 'Elegí un banner de al menos 960 × 320 píxeles, con proporción entre 2:1 y 4:1.';
  return undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function validOperation(value: unknown): boolean {
  if (value === undefined) return true;
  if (!record(value)) return false;
  if (value.action === 'keep' || value.action === 'remove')
    return Object.keys(value).length === 1;
  if (
    value.action !== 'replace' ||
    Object.keys(value).length !== 2 ||
    !record(value.upload)
  )
    return false;
  const file = value.upload;
  if (
    typeof file.fileName !== 'string' ||
    !file.fileName ||
    typeof file.mimeType !== 'string' ||
    typeof file.size !== 'number'
  )
    return false;
  if (
    file.kind === 'native'
      ? typeof file.uri !== 'string' || !file.uri
      : file.kind !== 'web' || !file.data || typeof file.data !== 'object'
  )
    return false;
  if (
    file.kind === 'web' &&
    (!(file.data instanceof Blob) || file.data.size !== file.size)
  )
    return false;
  return !validateServerIcon(file as ServerIconUpload);
}
export function validateSettingsInput(
  value: unknown,
): value is ServerSettingsInput {
  return (
    record(value) &&
    Object.keys(value).every((key) =>
      ['settingsVersion', 'name', 'icon', 'banner'].includes(key),
    ) &&
    isSettingsVersion(value.settingsVersion) &&
    (!('name' in value) || !validateSettingsName(value.name)) &&
    validOperation(value.icon) &&
    validOperation(value.banner)
  );
}

/** Additive projections tolerate absent fields, but never manufacture a write revision. */
export function settingsProjection(value: Record<string, unknown>) {
  if (
    (value.banner_url !== undefined &&
      value.banner_url !== null &&
      typeof value.banner_url !== 'string') ||
    (value.settings_version !== undefined &&
      !isSettingsVersion(value.settings_version))
  )
    throw new ServerSettingsError('temporary');
  return {
    ...(typeof value.banner_url === 'string'
      ? { bannerUrl: value.banner_url }
      : {}),
    ...(isSettingsVersion(value.settings_version)
      ? { settingsVersion: value.settings_version }
      : {}),
  };
}

/** Complete settings results are stricter than backward-compatible ordinary projections. */
export function parseSettings(
  value: unknown,
  serverId: string,
): ServerSettings {
  if (
    !record(value) ||
    Object.keys(value).length !== 5 ||
    value.server_id !== serverId ||
    validateSettingsName(value.name) ||
    !isSettingsVersion(value.settings_version) ||
    !(value.icon_url === null || typeof value.icon_url === 'string') ||
    !(value.banner_url === null || typeof value.banner_url === 'string')
  )
    throw new ServerSettingsError('temporary');
  return {
    serverId,
    name: value.name as string,
    settingsVersion: value.settings_version,
    ...(typeof value.icon_url === 'string' ? { iconUrl: value.icon_url } : {}),
    ...(typeof value.banner_url === 'string'
      ? { bannerUrl: value.banner_url }
      : {}),
  };
}
