import { PublicProfileError } from './publicProfile';

const maximum = 128 * 1024;
function utf8Size(value: string) {
  let bytes = 0;
  for (const point of value) {
    const code = point.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes > maximum) break;
  }
  return bytes;
}
/** Bound streamed bytes before parsing; native's text fallback receives the same UTF-8 limit. */
export async function readPublicProfileBody(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  if (Number(response.headers.get('Content-Length') ?? 0) > maximum)
    throw new PublicProfileError('unexpected_response');
  const reader = response.body?.getReader?.();
  if (!reader) {
    const value = await response.text();
    if (signal.aborted || value.length > maximum || utf8Size(value) > maximum)
      throw new PublicProfileError('unexpected_response');
    return JSON.parse(value) as unknown;
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      const next = await reader.read();
      if (signal.aborted) throw new PublicProfileError('unavailable');
      if (next.done) break;
      length += next.value.byteLength;
      if (length > maximum) throw new PublicProfileError('unexpected_response');
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    ) as unknown;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
