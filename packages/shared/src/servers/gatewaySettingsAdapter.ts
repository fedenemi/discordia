import {
  normalizeSettingsName,
  parseSettings,
  ServerSettingsError,
  validateSettingsInput,
  type ServerSettingsAdapter,
  type ServerSettingsInput,
} from './settings';

export type SettingsMultipartEncoder = (input: ServerSettingsInput) => FormData;
export function appendSettingsFields(
  form: FormData,
  input: ServerSettingsInput,
): void {
  form.append('settings_version', input.settingsVersion);
  if (input.name !== undefined)
    form.append('name', normalizeSettingsName(input.name));
  for (const field of ['icon', 'banner'] as const) {
    if (input[field]) form.append(`${field}_action`, input[field].action);
  }
}
export function webSettingsMultipart(input: ServerSettingsInput): FormData {
  const form = new FormData();
  appendSettingsFields(form, input);
  for (const field of ['icon', 'banner'] as const) {
    const operation = input[field];
    if (operation?.action !== 'replace') continue;
    if (operation.upload.kind !== 'web')
      throw new ServerSettingsError('validation');
    form.append(field, operation.upload.data, operation.upload.fileName);
  }
  return form;
}
function jsonInput(input: ServerSettingsInput) {
  return {
    settings_version: input.settingsVersion,
    ...(input.name !== undefined
      ? { name: normalizeSettingsName(input.name) }
      : {}),
    ...(input.icon ? { icon_action: input.icon.action } : {}),
    ...(input.banner ? { banner_action: input.banner.action } : {}),
  };
}
async function responseFailure(
  response: Response,
  mutation: boolean,
): Promise<ServerSettingsError> {
  if (response.status === 401 || response.status === 403)
    return new ServerSettingsError('denied');
  if (response.status === 404) return new ServerSettingsError('unavailable');
  if (response.status === 409) return new ServerSettingsError('conflict');
  if (response.status === 415 || response.status === 422)
    return new ServerSettingsError('validation');
  try {
    const body = (await response.json()) as { detail?: unknown };
    if (
      (response.status === 502 &&
        body.detail === 'Server settings upload failed') ||
      (response.status === 503 &&
        body.detail === 'Server settings uploads are unavailable')
    )
      return new ServerSettingsError('upload');
  } catch {
    /* An untrusted body cannot prove that a mutation rolled back. */
  }
  return new ServerSettingsError(mutation ? 'uncertain' : 'temporary');
}

type Options = {
  apiBaseUrl: string;
  getAuthorization: () => { accessToken: string } | undefined;
  fetch?: typeof fetch;
  settingsMultipart?: SettingsMultipartEncoder;
};

function requestInit(
  options: Options,
  id: string,
  input?: ServerSettingsInput,
): RequestInit {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      id,
    ) ||
    (input && !validateSettingsInput(input))
  )
    throw new ServerSettingsError('validation');
  const auth = options.getAuthorization();
  if (!auth) throw new ServerSettingsError('denied');
  const multipart =
    input && [input.icon, input.banner].some((op) => op?.action === 'replace');
  const body = input
    ? multipart
      ? (options.settingsMultipart ?? webSettingsMultipart)(input)
      : JSON.stringify(jsonInput(input))
    : undefined;
  return {
    method: input ? 'PATCH' : 'GET',
    body,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${auth.accessToken}`,
      ...(input && !multipart ? { 'Content-Type': 'application/json' } : {}),
    },
    cache: 'no-store',
  };
}

/** Own both deadline and caller cancellation until response-body validation finishes. */
function boundedRequest(signal?: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(abort, 15_000);
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    },
  };
}

/** One attempt only: interruptions after dispatch require read-based recovery, never PATCH replay. */
class GatewaySettingsAdapter implements ServerSettingsAdapter {
  constructor(private options: Options) {}
  readSettings = (id: string, signal?: AbortSignal) =>
    this.request(id, undefined, signal);
  updateSettings = (
    id: string,
    input: ServerSettingsInput,
    signal?: AbortSignal,
  ) => this.request(id, input, signal);
  private async request(
    id: string,
    input?: ServerSettingsInput,
    signal?: AbortSignal,
  ) {
    const init = requestInit(this.options, id, input);
    const attempt = boundedRequest(signal);
    let dispatched = false;
    try {
      if (attempt.signal.aborted) throw new ServerSettingsError('temporary');
      dispatched = true;
      const send = this.options.fetch ?? globalThis.fetch;
      const response = await send(
        `${this.options.apiBaseUrl.replace(/\/$/, '')}/api/v1/servers/${id}/settings`,
        { ...init, signal: attempt.signal },
      );
      if (response.status !== 200)
        throw await responseFailure(response, !!input);
      const result = parseSettings(await response.json(), id);
      if (
        input &&
        BigInt(result.settingsVersion) < BigInt(input.settingsVersion)
      )
        throw new ServerSettingsError('temporary');
      return result;
    } catch (error) {
      if (error instanceof ServerSettingsError && error.code !== 'temporary')
        throw error;
      throw new ServerSettingsError(
        input && dispatched ? 'uncertain' : 'temporary',
      );
    } finally {
      attempt.dispose();
    }
  }
}

export function createGatewaySettingsAdapter(
  options: Options,
): ServerSettingsAdapter {
  return new GatewaySettingsAdapter(options);
}
