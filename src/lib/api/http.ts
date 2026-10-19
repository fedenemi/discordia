import { apiBaseUrl } from '../config/api';

/** Safe error categories; UI code never displays an upstream response body. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, options?: ErrorOptions) {
    super(code, options);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function errorCode(body: unknown): string {
  if (
    typeof body === 'object' &&
    body !== null &&
    'code' in body &&
    typeof body.code === 'string' &&
    /^[a-z_]{1,80}$/.test(body.code)
  ) {
    return body.code;
  }
  return 'request_failed';
}

/**
 * Keep all requests inside the configured Gateway boundary and bound their lifetime.
 * A timeout/network failure has an unknown outcome: this transport never retries it.
 * Session endpoints opt into cookies; other operations use only their Bearer token.
 */
export async function gatewayRequest(
  path: string,
  options: RequestInit = {},
): Promise<unknown> {
  const url = new URL(`${apiBaseUrl}${path}`);
  if (
    !/^\/v1\//.test(path) ||
    !url.href.startsWith(`${apiBaseUrl}/v1/`) ||
    /[#\\]/.test(path)
  ) {
    throw new ApiError(0, 'invalid_api_path');
  }
  const timeout = AbortSignal.timeout(10_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');
  let response: Response;
  try {
    response = await fetch(url.href, {
      ...options,
      headers,
      signal,
      cache: 'no-store',
      credentials: options.credentials ?? 'omit',
      redirect: 'error',
    });
  } catch (cause) {
    const code = options.signal?.aborted ? 'request_cancelled' : 'connection_failed';
    throw new ApiError(0, code, { cause });
  }
  return readResponse(response);
}

async function readResponse(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  let body: unknown;
  try {
    body = await response.json();
  } catch (cause) {
    if (!response.ok) throw new ApiError(response.status, 'request_failed', { cause });
    throw new ApiError(response.status, 'invalid_response', { cause });
  }
  if (!response.ok) throw new ApiError(response.status, errorCode(body));
  return body;
}
