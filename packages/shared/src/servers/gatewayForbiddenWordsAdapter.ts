import {
  ForbiddenWordsError,
  parseForbiddenWords,
  validateForbiddenWords,
  type ForbiddenWordsAdapter,
  type ForbiddenWordsInput,
} from './forbiddenWords';
import { isSettingsVersion } from './settings';

type Options = {
  apiBaseUrl: string;
  getAuthorization: () => { accessToken: string } | undefined;
  fetch?: typeof fetch;
};

function responseError(status: number, mutation: boolean): ForbiddenWordsError {
  if (status === 401 || status === 403)
    return new ForbiddenWordsError('denied');
  if (status === 404) return new ForbiddenWordsError('unavailable');
  if (status === 409) return new ForbiddenWordsError('conflict');
  if (status === 422) return new ForbiddenWordsError('validation');
  return new ForbiddenWordsError(mutation ? 'uncertain' : 'temporary');
}

function requestInit(
  options: Options,
  id: string,
  input?: ForbiddenWordsInput,
): RequestInit {
  if (
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ||
    (input &&
      (!isSettingsVersion(input.version) ||
        validateForbiddenWords(input.words)))
  )
    throw new ForbiddenWordsError('validation');
  const auth = options.getAuthorization();
  if (!auth) throw new ForbiddenWordsError('denied');
  return {
    method: input ? 'PUT' : 'GET',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${auth.accessToken}`,
      ...(input ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(input
      ? {
          body: JSON.stringify({
            words: input.words,
            forbidden_words_version: input.version,
          }),
        }
      : {}),
  };
}

/** Own cancellation through body parsing, with no write replay after an uncertain dispatch. */
export function createGatewayForbiddenWordsAdapter(
  options: Options,
): ForbiddenWordsAdapter {
  async function request(
    id: string,
    input?: ForbiddenWordsInput,
    signal?: AbortSignal,
  ) {
    const init = requestInit(options, id, input);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(abort, 15_000);
    let dispatched = false;
    try {
      if (controller.signal.aborted) throw new ForbiddenWordsError('temporary');
      dispatched = true;
      const response = await (options.fetch ?? globalThis.fetch)(
        `${options.apiBaseUrl.replace(/\/$/, '')}/api/v1/servers/${id}/forbidden-words`,
        { ...init, signal: controller.signal },
      );
      if (response.status !== 200)
        throw responseError(response.status, !!input);
      const snapshot = parseForbiddenWords(await response.json(), id);
      if (
        controller.signal.aborted ||
        (input && BigInt(snapshot.version) < BigInt(input.version))
      )
        throw new ForbiddenWordsError('temporary');
      return snapshot;
    } catch (error) {
      if (error instanceof ForbiddenWordsError && error.code !== 'temporary')
        throw error;
      throw new ForbiddenWordsError(
        input && dispatched ? 'uncertain' : 'temporary',
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
  return {
    read: (id, signal) => request(id, undefined, signal),
    replace: (id, input, signal) => request(id, input, signal),
  };
}
