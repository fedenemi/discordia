import type { ServerIconUpload } from './servers';

/** One Servers-owned custom emoji. The UUID is identity; names are unique per server. */
export type CustomEmoji = Readonly<{
  id: string;
  name: string;
  imageUrl: string;
  createdAt: string;
}>;

/** `canManage` only hides controls; Servers rechecks authority on every mutation. */
export type CustomEmojiCatalog = Readonly<{
  serverId: string;
  capacity: number;
  canManage: boolean;
  emojis: readonly CustomEmoji[];
}>;

/** Platform file handles share the server-icon shape: a Web Blob or a native URI. */
export type CustomEmojiImage = ServerIconUpload;

export type CustomEmojisAdapter = Readonly<{
  read(serverId: string, signal?: AbortSignal): Promise<CustomEmojiCatalog>;
  upload(
    serverId: string,
    name: string,
    image: CustomEmojiImage,
  ): Promise<CustomEmoji>;
  remove(serverId: string, emojiId: string): Promise<void>;
}>;

export const CUSTOM_EMOJI_NAME_PATTERN = /^[A-Za-z0-9_]{2,32}$/;
export const MAX_CUSTOM_EMOJI_BYTES = 5 * 1024 * 1024;
export const CUSTOM_EMOJI_MIME_TYPES: readonly string[] = [
  'image/png',
  'image/webp',
  'image/gif',
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type CustomEmojiErrorCode =
  | 'name'
  | 'format'
  | 'too_large'
  | 'invalid_image'
  | 'capacity'
  | 'duplicate'
  | 'denied'
  | 'unavailable'
  | 'missing'
  | 'upload'
  | 'upload_unavailable'
  | 'validation'
  | 'temporary'
  | 'uncertain';

const messages: Record<CustomEmojiErrorCode, string> = {
  name: 'Usá entre 2 y 32 letras sin acentos, números o guiones bajos, sin espacios.',
  format: 'Elegí una imagen PNG, WebP o GIF.',
  too_large: 'La imagen no puede superar 5 MB.',
  invalid_image: 'No pudimos leer la imagen. Elegí otro archivo.',
  capacity:
    'El servidor no tiene espacios libres para emojis. Eliminá uno antes de subir otro.',
  duplicate: 'Ya existe un emoji con ese nombre en este servidor.',
  denied: 'No tenés permiso para administrar los emojis de este servidor.',
  unavailable: 'Este servidor no está disponible.',
  missing: 'Ese emoji ya no existe. Actualizamos la lista.',
  upload: 'No pudimos subir la imagen. El emoji no se guardó.',
  upload_unavailable:
    'La subida de emojis no está disponible en este momento. Intentá más tarde.',
  validation: 'Revisá el nombre y la imagen del emoji.',
  temporary: 'No pudimos cargar los emojis. Intentá nuevamente.',
  uncertain:
    'No pudimos confirmar la operación. Revisá la lista actualizada antes de reintentar.',
};

/** Safe Spanish feedback; provider details are mapped by code, never displayed. */
export class CustomEmojiError extends Error {
  constructor(public readonly code: CustomEmojiErrorCode) {
    super(messages[code]);
    this.name = 'CustomEmojiError';
  }
}

export function validateCustomEmojiName(name: string): string | undefined {
  return CUSTOM_EMOJI_NAME_PATTERN.test(name) ? undefined : messages.name;
}

/** Mirrors Servers' transport checks so CA2 rejections need no round trip.
 * Servers still decodes the bytes; a renamed file is rejected there.
 */
export function customEmojiImageErrorCode(
  image: CustomEmojiImage,
): 'format' | 'invalid_image' | 'too_large' | undefined {
  if (!CUSTOM_EMOJI_MIME_TYPES.includes(image.mimeType.trim().toLowerCase()))
    return 'format';
  if (!Number.isSafeInteger(image.size) || image.size <= 0)
    return 'invalid_image';
  if (image.size > MAX_CUSTOM_EMOJI_BYTES) return 'too_large';
  return undefined;
}

export function validateCustomEmojiImage(
  image: CustomEmojiImage,
): string | undefined {
  const code = customEmojiImageErrorCode(image);
  return code && messages[code];
}

/** Local admission against the last catalog read. Servers repeats every check. */
export function validateCustomEmojiUpload(
  catalog: CustomEmojiCatalog | undefined,
  name: string,
  image: CustomEmojiImage | undefined,
): string | undefined {
  if (catalog && !catalog.canManage) return messages.denied;
  if (catalog && catalog.emojis.length >= catalog.capacity)
    return messages.capacity;
  const nameError = validateCustomEmojiName(name);
  if (nameError) return nameError;
  if (catalog?.emojis.some((emoji) => emoji.name === name))
    return messages.duplicate;
  if (!image) return 'Elegí una imagen para el emoji.';
  return validateCustomEmojiImage(image);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Runtime validation of one emoji; image URLs must be absolute HTTP(S). */
export function parseCustomEmoji(value: unknown): CustomEmoji {
  if (
    !record(value) ||
    typeof value.id !== 'string' ||
    !UUID.test(value.id) ||
    typeof value.name !== 'string' ||
    !CUSTOM_EMOJI_NAME_PATTERN.test(value.name) ||
    typeof value.image_url !== 'string' ||
    !/^https?:\/\/\S+$/i.test(value.image_url) ||
    typeof value.created_at !== 'string' ||
    Number.isNaN(Date.parse(value.created_at))
  )
    throw new CustomEmojiError('temporary');
  return {
    id: value.id,
    name: value.name,
    imageUrl: value.image_url,
    createdAt: value.created_at,
  };
}

export function parseCustomEmojiCatalog(
  value: unknown,
  serverId: string,
): CustomEmojiCatalog {
  if (
    !record(value) ||
    value.server_id !== serverId ||
    !Number.isSafeInteger(value.capacity) ||
    (value.capacity as number) < 0 ||
    typeof value.can_manage !== 'boolean' ||
    !Array.isArray(value.emojis) ||
    value.emojis.length > (value.capacity as number)
  )
    throw new CustomEmojiError('temporary');
  const emojis = value.emojis.map(parseCustomEmoji);
  if (new Set(emojis.map((emoji) => emoji.id)).size !== emojis.length)
    throw new CustomEmojiError('temporary');
  return {
    serverId,
    capacity: value.capacity as number,
    canManage: value.can_manage,
    emojis: [...emojis].sort((a, b) => (a.name < b.name ? -1 : 1)),
  };
}

export function isCustomEmojiId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
