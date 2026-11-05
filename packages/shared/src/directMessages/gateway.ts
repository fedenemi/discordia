import { getActiveSession } from '../auth/activeSession';
import {
  DirectError,
  isDirectId,
  object,
  parseDirectRow,
  parseDirectSummary,
  sequence,
  type DirectAdapter,
  type DirectHistoryPage,
  type DirectListPage,
} from './protocol';
import { connectDirectSocket, type DirectSocketFactory } from './socket';

/** Gateway-only no-store reads. Abort covers body parsing as well as the request;
 * a session replacement invalidates results even if a native fetch ignores abort.
 */
class GatewayDirectAdapter implements DirectAdapter {
  constructor(
    private base: string,
    private open: DirectSocketFactory,
    private fetcher: typeof fetch,
  ) {}
  private async read(path: string, signal: AbortSignal, missing = false) {
    const session = getActiveSession();
    if (!session || signal.aborted) throw new DirectError('connection');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 10_000);
    try {
      // Native browser fetch must not receive the adapter as its receiver.
      const fetcher = this.fetcher;
      const response = await fetcher(
        new URL(
          `/api/v1/messages/direct-conversations${path}`,
          this.base,
        ).toString(),
        {
          signal: controller.signal,
          cache: 'no-store',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${session.accessToken}`,
          },
        },
      );
      if (missing && response.status === 404) return null;
      if (response.status !== 200)
        throw new DirectError(
          response.status === 401 ? 'connection' : 'unavailable',
        );
      const result: unknown = await response.json();
      const next = getActiveSession();
      if (
        controller.signal.aborted ||
        next?.identity.sessionId !== session.identity.sessionId ||
        next?.identity.userId !== session.identity.userId
      )
        throw new DirectError('connection');
      return object(result);
    } catch (error) {
      throw error instanceof DirectError
        ? error
        : new DirectError('unavailable');
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
  private user() {
    const id = getActiveSession()?.identity.userId;
    if (!id) throw new DirectError('connection');
    return id;
  }
  connect(
    listener: Parameters<DirectAdapter['connect']>[0],
    signal: AbortSignal,
  ) {
    return connectDirectSocket(this.base, this.open, listener, signal);
  }
  async list(signal: AbortSignal, cursor?: string) {
    const owner = this.user();
    const page = object(
      await this.read(
        `?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        signal,
      ),
    );
    if (
      !Array.isArray(page.items) ||
      page.items.length > 50 ||
      !(page.next_cursor === null || isDirectId(page.next_cursor))
    )
      throw new DirectError('unavailable');
    const items = page.items.map((item) => parseDirectSummary(item, owner));
    if (
      new Set(items.map((row) => row.id)).size !== items.length ||
      (page.next_cursor !== null &&
        (items.at(-1)?.id !== page.next_cursor || cursor === page.next_cursor))
    )
      throw new DirectError('unavailable');
    return { items, next_cursor: page.next_cursor } as DirectListPage;
  }
  async withRecipient(id: string, signal: AbortSignal) {
    if (!isDirectId(id) || id === this.user())
      throw new DirectError('invalid_request');
    const owner = this.user();
    const value = await this.read(`/with/${id}`, signal, true);
    if (!value) return null;
    const row = parseDirectSummary(value, owner);
    if (!row.participants.includes(id)) throw new DirectError('unavailable');
    return row;
  }
  async history(
    id: string,
    signal: AbortSignal,
    after = '0',
    through?: string,
  ) {
    if (!isDirectId(id)) throw new DirectError('invalid_request');
    const owner = this.user();
    const params = new URLSearchParams({
      after: sequence(after),
      limit: '50',
    });
    if (through !== undefined) params.set('through', sequence(through));
    const page = object(await this.read(`/${id}/messages?${params}`, signal));
    const bound = sequence(page.through);
    if (
      (through !== undefined && bound !== through) ||
      BigInt(bound) < BigInt(after) ||
      !Array.isArray(page.items) ||
      page.items.length > 50 ||
      typeof page.has_more !== 'boolean'
    )
      throw new DirectError('unavailable');
    const items = page.items.map((item) => parseDirectRow(item, owner));
    let position = BigInt(after);
    for (const row of items) {
      if (
        row.conversation_id !== id ||
        BigInt(row.sequence) !== position + 1n ||
        BigInt(row.sequence) > BigInt(bound)
      )
        throw new DirectError('unavailable');
      position = BigInt(row.sequence);
    }
    if (
      page.has_more
        ? page.next_cursor !== String(position) ||
          !items.length ||
          position >= BigInt(bound)
        : page.next_cursor !== null || position !== BigInt(bound)
    )
      throw new DirectError('unavailable');
    return {
      items,
      has_more: page.has_more,
      next_cursor: page.next_cursor,
      through: bound,
    } as DirectHistoryPage;
  }
}

export function createGatewayDirectAdapter(
  base: string,
  open: DirectSocketFactory,
  fetcher: typeof fetch = fetch,
): DirectAdapter {
  return new GatewayDirectAdapter(base, open, fetcher);
}
