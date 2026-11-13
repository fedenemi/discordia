import { vi } from 'vitest';
import { setActiveSession } from '../auth/activeSession';
import type {
  DirectAdapter,
  DirectCommand,
  DirectListener,
  DirectRow,
  DirectSummary,
} from './protocol';
export const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const me = id(1),
  peer = id(2),
  conversation = id(3);
export function login(session = id(4), user = me) {
  setActiveSession({
    identity: { userId: user, sessionId: session, isStaff: false },
    accessToken: 'test-access',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2030-01-01T00:00:00Z',
    sessionExpiresAt: '2030-01-01T00:00:00Z',
  });
}
export function row(position = '1', revision = 0): DirectRow {
  return {
    id: id(100 + Number(BigInt(position) % 1000n)),
    conversation_id: conversation,
    author_id: me,
    recipient_id: peer,
    client_message_id: id(200 + Number(BigInt(position) % 1000n)),
    sequence: position,
    content: 'Hello',
    attachments: [],
    revision,
    created_at: '2026-11-03T12:00:00Z',
    edited_at: revision ? '2026-11-03T12:01:00Z' : null,
    deleted_at: null,
  };
}
export function summary(): DirectSummary {
  return {
    id: conversation,
    participants: [me, peer],
    created_at: '2026-11-03T12:00:00Z',
    updated_at: '2026-11-03T12:00:00Z',
    last_sequence: '1',
  };
}
export function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
export function fixture() {
  let listener!: DirectListener;
  const command = vi.fn(async (command: DirectCommand) =>
    command.type === 'dm.send.v1'
      ? {
          ...row(),
          client_message_id: command.client_message_id,
          content: command.content,
          recipient_id: command.recipient_id,
        }
      : {
          ...row('1', 1),
          content: command.type === 'dm.edit.v1' ? command.content : null,
          deleted_at:
            command.type === 'dm.delete.v1' ? '2026-11-03T12:01:00Z' : null,
        },
  );
  const close = vi.fn();
  const adapter: DirectAdapter = {
    connect: vi.fn((next, signal) => {
      listener = next;
      signal.addEventListener('abort', close);
      return { command, close };
    }),
    list: vi.fn(async () => ({ items: [summary()], next_cursor: null })),
    withRecipient: vi.fn(async () => summary()),
    history: vi.fn(async () => ({
      items: [row()],
      has_more: false,
      next_cursor: null,
      through: '1',
    })),
  };
  return {
    adapter,
    command,
    close,
    listener: () => listener,
    names: vi.fn(
      async () => new Map([[peer, { displayName: 'Ana', avatarUrl: null }]]),
    ),
  };
}
export class FakeSocket {
  readyState = 1;
  listeners = new Map<string, Set<(event: MessageEvent) => void>>();
  send = vi.fn();
  close = vi.fn();
  addEventListener(type: string, cb: (event: MessageEvent) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(cb);
  }
  removeEventListener(type: string, cb: (event: MessageEvent) => void) {
    this.listeners.get(type)?.delete(cb);
  }
  emit(type: string, data?: unknown) {
    this.listeners
      .get(type)
      ?.forEach((cb) => cb({ data: JSON.stringify(data) } as MessageEvent));
  }
  receive(data: unknown) {
    this.emit('message', data);
  }
}
