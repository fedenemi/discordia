import {
  CustomEmojiError,
  customEmojiImageErrorCode,
  isCustomEmojiId,
  parseCustomEmoji,
  parseCustomEmojiCatalog,
  validateCustomEmojiName,
  type CustomEmojiErrorCode,
  type CustomEmojiImage,
  type CustomEmojisAdapter,
} from './customEmojis';

/** Platforms own file encoding: Web appends a Blob, Android an Expo File. */
export type CustomEmojiMultipartEncoder = (
  name: string,
  image: CustomEmojiImage,
) => FormData;

export function webCustomEmojiMultipart(
  name: string,
  image: CustomEmojiImage,
): FormData {
  if (image.kind !== 'web') throw new CustomEmojiError('validation');
  const form = new FormData();
  form.append('name', name);
  form.append('image', image.data, image.fileName);
  return form;
}

type Options = {
  apiBaseUrl: string;
  getAuthorization: () => { accessToken: string } | undefined;
  fetch?: typeof fetch;
  multipart?: CustomEmojiMultipartEncoder;
};

const details: Record<string, CustomEmojiErrorCode> = {
  'Custom emoji capacity reached': 'capacity',
  'Custom emoji name already exists': 'duplicate',
  'Invalid custom emoji name': 'name',
  'Unsupported custom emoji image format': 'format',
  'Custom emoji image is too large': 'too_large',
  'Invalid custom emoji image': 'invalid_image',
  'Custom emoji not found': 'missing',
};

/** Map only definite refusals. Anything else after a dispatched mutation is
 * uncertain: the emoji may exist, so the caller must re-read before retrying.
 */
async function responseError(
  response: Response,
  mutation: boolean,
): Promise<CustomEmojiError> {
  const status = response.status;
  if (status === 401 || status === 403) return new CustomEmojiError('denied');
  if (status === 502) return new CustomEmojiError('upload');
  if (status === 503) return new CustomEmojiError('upload_unavailable');
  if (status === 415) return new CustomEmojiError('validation');
  let detail: unknown;
  try {
    detail = ((await response.json()) as { detail?: unknown }).detail;
  } catch {
    /* A missing body still identifies the status class below. */
  }
  const known = typeof detail === 'string' ? details[detail] : undefined;
  if (known) return new CustomEmojiError(known);
  if (status === 404) return new CustomEmojiError('unavailable');
  if (status === 409 || status === 422)
    return new CustomEmojiError('validation');
  return new CustomEmojiError(mutation ? 'uncertain' : 'temporary');
}

/** One attempt with a 15-second deadline through body parsing. A dispatched
 * mutation that fails without a definite refusal is reported as uncertain.
 */
async function emojiRequest<T>(
  options: Options,
  url: string,
  init: RequestInit,
  expected: number,
  parse: (response: Response) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const auth = options.getAuthorization();
  if (!auth) throw new CustomEmojiError('denied');
  const mutation = init.method !== 'GET';
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(abort, 15_000);
  let dispatched = false;
  try {
    if (controller.signal.aborted) throw new CustomEmojiError('temporary');
    dispatched = true;
    const response = await (options.fetch ?? globalThis.fetch)(url, {
      ...init,
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${auth.accessToken}`,
      },
    });
    if (response.status !== expected)
      throw await responseError(response, mutation);
    return await parse(response);
  } catch (error) {
    if (error instanceof CustomEmojiError && error.code !== 'temporary')
      throw error;
    throw new CustomEmojiError(
      mutation && dispatched ? 'uncertain' : 'temporary',
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function requireId(value: string) {
  if (!isCustomEmojiId(value)) throw new CustomEmojiError('validation');
}

/**
 * Gateway client for Servers' emoji catalog. Uploads and deletions are never
 * replayed automatically because a lost response may hide a committed change.
 */
export function createGatewayCustomEmojisAdapter(
  options: Options,
): CustomEmojisAdapter {
  const url = (serverId: string, suffix = '') =>
    `${options.apiBaseUrl.replace(/\/$/, '')}/api/v1/servers/${serverId}/emojis${suffix}`;
  return {
    async read(serverId, signal) {
      requireId(serverId);
      return emojiRequest(
        options,
        url(serverId),
        { method: 'GET' },
        200,
        async (response) =>
          parseCustomEmojiCatalog(await response.json(), serverId),
        signal,
      );
    },
    async upload(serverId, name, image) {
      requireId(serverId);
      if (validateCustomEmojiName(name)) throw new CustomEmojiError('name');
      const imageError = customEmojiImageErrorCode(image);
      if (imageError) throw new CustomEmojiError(imageError);
      const body = (options.multipart ?? webCustomEmojiMultipart)(name, image);
      return emojiRequest(
        options,
        url(serverId),
        { method: 'POST', body },
        201,
        async (response) => parseCustomEmoji(await response.json()),
      );
    },
    async remove(serverId, emojiId) {
      requireId(serverId);
      requireId(emojiId);
      await emojiRequest(
        options,
        url(serverId, `/${emojiId}`),
        { method: 'DELETE' },
        204,
        async () => undefined,
      );
    },
  };
}
