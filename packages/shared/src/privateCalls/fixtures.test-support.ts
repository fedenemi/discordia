import { vi } from 'vitest';
import { setActiveSession } from '../auth/activeSession';
import type { CallAudioDevice, CallAudioFactory } from './audio';
import type { PrivateCall } from './protocol';
export const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const me = id(1),
  other = id(2),
  endpoint = id(10);
export function login(userId = me, sessionId = id(3)) {
  setActiveSession({
    accessToken: 'test-access',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    sessionExpiresAt: '2099-01-02T00:00:00Z',
    identity: { userId, sessionId, isStaff: false },
  });
}
export const call = (patch: Partial<PrivateCall> = {}): PrivateCall => ({
  id: id(20),
  conversation_id: id(21),
  caller_id: me,
  callee_id: other,
  caller_endpoint: endpoint,
  callee_endpoint: null,
  state: 'ringing',
  revision: 0,
  created_at: '2026-11-08T12:00:00Z',
  ring_deadline: '2026-11-08T12:00:30Z',
  ended_at: null,
  reason: null,
  ...patch,
});
export class FakeCallSocket extends EventTarget {
  readyState = 1;
  send = vi.fn<(raw: string) => void>();
  close = vi.fn();
  emit(value: unknown) {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(value) }),
    );
  }
  ready(value = endpoint) {
    this.emit({ type: 'call.ready.v1', endpoint_id: value });
  }
  commands(type?: string) {
    return this.send.mock.calls
      .map(([raw]) => JSON.parse(raw))
      .filter((row) => !type || row.type === type);
  }
}
export function deviceFixture() {
  const peer = {
    remoteDescription: null as unknown,
    signalingState: 'stable',
    createOffer: vi.fn(async () => ({ sdp: 'offer' })),
    createAnswer: vi.fn(async () => ({ sdp: 'answer' })),
    setLocalDescription: vi.fn(async (value: { type: string }) => {
      peer.signalingState =
        value.type === 'offer' ? 'have-local-offer' : 'stable';
    }),
    setRemoteDescription: vi.fn(async (value: unknown) => {
      peer.remoteDescription = value;
    }),
    addIceCandidate: vi.fn(async () => {}),
  };
  const device: CallAudioDevice = { peer, mute: vi.fn(), close: vi.fn() };
  let events!: Parameters<CallAudioFactory>[0];
  const factory = vi.fn<CallAudioFactory>(async (next) => {
    events = next;
    return device;
  });
  return { peer, device, factory, events: () => events };
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
