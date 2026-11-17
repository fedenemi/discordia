import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession } from '../auth/activeSession';
import { claimConversationAudio } from '../voice/audioOwnership';
import { PrivateCallSession } from './session';
import type { CallAudioDevice, CallAudioFactory } from './audio';
import {
  call,
  deferred,
  deviceFixture,
  endpoint,
  FakeCallSocket,
  id,
  login,
  me,
  other,
} from './fixtures.test-support';
const owners: PrivateCallSession[] = [];
const flush = async () => {
  for (let i = 0; i < 15; i++) await Promise.resolve();
};
function fixture(audio?: CallAudioFactory) {
  const devices = deviceFixture();
  const sockets: FakeCallSocket[] = [];
  let next = 100;
  const owner = new PrivateCallSession({
    base: 'https://gateway.example',
    createId: () => id(next++),
    refresh: vi.fn(async () => {}),
    audio: audio ?? devices.factory,
    open: () => {
      const socket = new FakeCallSocket();
      socket.send.mockImplementation((raw) => {
        const command = JSON.parse(raw);
        if (command.type === 'call.sync.v1')
          queueMicrotask(() =>
            socket.emit({
              type: 'call.ack.v1',
              request_id: command.request_id,
              call: null,
            }),
          );
        if (command.type === 'call.signal.v1')
          queueMicrotask(() =>
            socket.emit({
              type: 'call.signal_ack.v1',
              request_id: command.request_id,
              call_id: command.call_id,
            }),
          );
      });
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
  });
  owners.push(owner);
  owner.mount();
  owner.resume();
  sockets[0].ready();
  return {
    owner,
    devices,
    sockets,
    socket: sockets[0],
    ack(type: string, state = call()) {
      const command = sockets[0].commands(type).at(-1)!;
      sockets[0].emit({
        type: 'call.ack.v1',
        request_id: command.request_id,
        call: state,
      });
    },
  };
}
const active = () =>
  call({ state: 'active', revision: 1, callee_endpoint: id(11) });
const ended = () =>
  call({
    state: 'ended',
    revision: 2,
    reason: 'hung_up',
    ended_at: '2026-11-08T12:01:00Z',
    callee_endpoint: id(11),
  });
beforeEach(() => {
  vi.useFakeTimers();
  login();
});
afterEach(() => {
  owners.splice(0).forEach((owner) => owner.dispose());
  clearActiveSession();
  vi.useRealTimers();
});
describe('private-call session and device ownership', () => {
  it('captures only after explicit start and acceptance, then sends the caller offer', async () => {
    const f = fixture();
    await flush();
    f.owner.start(id(21));
    f.ack('call.start.v1');
    await flush();
    expect(f.devices.factory).not.toHaveBeenCalled();
    f.socket.emit({ type: 'call.state.v1', call: active() });
    await flush();
    expect(f.devices.factory).toHaveBeenCalledOnce();
    expect(f.socket.commands('call.signal.v1')[0].signal).toEqual({
      type: 'offer',
      sdp: 'offer',
    });
    f.devices.events().connected();
    expect(f.owner.getSnapshot().media).toBe('connected');
    f.owner.mute();
    expect(f.devices.device.mute).toHaveBeenLastCalledWith(true);
    f.owner.end();
    expect(f.devices.device.close).toHaveBeenCalledOnce();
    expect(f.owner.getSnapshot().media).toBe('idle');
    expect(f.socket.commands('call.end.v1')).toHaveLength(1);
    f.socket.emit({ type: 'call.state.v1', call: ended() });
    expect(f.owner.canStart()).toBe(true);
  });
  it('rings without capture; another accepting device wins without local media', async () => {
    login(other);
    const f = fixture();
    await flush();
    f.socket.emit({
      type: 'call.state.v1',
      call: call({ caller_endpoint: id(12) }),
    });
    expect(f.owner.getSnapshot().incoming).toBe(true);
    expect(f.devices.factory).not.toHaveBeenCalled();
    f.owner.accept();
    f.ack(
      'call.accept.v1',
      call({
        caller_endpoint: id(12),
        state: 'active',
        revision: 1,
        callee_endpoint: id(99),
      }),
    );
    await flush();
    expect(f.owner.getSnapshot().selected).toBe(false);
    expect(f.devices.factory).not.toHaveBeenCalled();
  });
  it('accepts as callee and answers an offer arriving while capture is pending', async () => {
    login(other);
    const d = deviceFixture();
    const pending = deferred<CallAudioDevice>();
    const f = fixture(async () => pending.promise);
    await flush();
    const ring = call({ caller_endpoint: id(12) });
    f.socket.emit({ type: 'call.state.v1', call: ring });
    f.owner.accept();
    f.ack('call.accept.v1', {
      ...ring,
      state: 'active',
      revision: 1,
      callee_endpoint: endpoint,
    });
    f.socket.emit({
      type: 'call.signal.v1',
      call_id: ring.id,
      revision: 1,
      source_endpoint: id(12),
      target_endpoint: endpoint,
      signal: { type: 'offer', sdp: 'remote-offer' },
    });
    pending.resolve(d.device);
    await flush();
    expect(d.peer.createOffer).not.toHaveBeenCalled();
    expect(d.peer.createAnswer).toHaveBeenCalledOnce();
    expect(f.socket.commands('call.signal.v1')[0].signal.type).toBe('answer');
  });
  it.each(['before acceptance', 'after acceptance'])(
    'server join retires acceptance after a delayed ringing sync (%s)',
    async (joinWhen) => {
      login(other);
      const f = fixture();
      const ring = call({ caller_endpoint: id(12) });
      f.socket.emit({ type: 'call.state.v1', call: ring });
      f.owner.accept();
      // The initial sync was sent before the incoming state and returns late.
      f.ack('call.sync.v1', ring);
      let releaseServer: (() => void) | undefined;
      if (joinWhen === 'before acceptance')
        releaseServer = claimConversationAudio(vi.fn());
      f.ack('call.accept.v1', {
        ...ring,
        state: 'active',
        revision: 1,
        callee_endpoint: endpoint,
      });
      await flush();
      if (joinWhen === 'after acceptance') {
        expect(f.devices.factory).toHaveBeenCalledOnce();
        releaseServer = claimConversationAudio(vi.fn());
        expect(f.devices.device.close).toHaveBeenCalledOnce();
        expect(f.socket.commands('call.end.v1')).toHaveLength(1);
      } else {
        expect(f.socket.close).toHaveBeenCalled();
        expect(f.devices.factory).not.toHaveBeenCalled();
      }
      expect(f.owner.getSnapshot().media).toBe('idle');
      releaseServer?.();
    },
  );
  it('releases capture that finishes after cancellation and ignores old SDP', async () => {
    const d = deviceFixture();
    const pending = deferred<CallAudioDevice>();
    const f = fixture(() => pending.promise);
    await flush();
    f.owner.start(id(21));
    f.ack('call.start.v1');
    f.socket.emit({ type: 'call.state.v1', call: active() });
    f.owner.end();
    pending.resolve(d.device);
    await flush();
    expect(d.device.close).toHaveBeenCalledOnce();
    expect(d.peer.createOffer).not.toHaveBeenCalled();
    expect(f.socket.commands('call.signal.v1')).toHaveLength(0);
  });
  it('stops selected audio on socket loss and reconnects using reads only', async () => {
    const f = fixture();
    await flush();
    f.owner.start(id(21));
    f.ack('call.start.v1');
    f.socket.emit({ type: 'call.state.v1', call: active() });
    await flush();
    f.socket.dispatchEvent(new Event('close'));
    expect(f.devices.device.close).toHaveBeenCalledOnce();
    expect(f.owner.getSnapshot().error).toMatch(/El audio se detuvo/);
    await vi.advanceTimersByTimeAsync(1000);
    f.sockets[1].ready(id(40));
    await flush();
    expect(
      f.sockets[1]
        .commands()
        .every((command) => command.type === 'call.sync.v1'),
    ).toBe(true);
    f.sockets[1].emit({ type: 'call.state.v1', call: active() });
    expect(f.devices.factory).toHaveBeenCalledOnce();
    expect(f.owner.getSnapshot().selected).toBe(false);
  });
  it('reconnects silently when the socket is lost with no call on it', async () => {
    const f = fixture();
    await flush();
    f.socket.dispatchEvent(new Event('close'));
    expect(f.owner.getSnapshot().connection).toBe('disconnected');
    expect(f.owner.getSnapshot().error).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    f.sockets[1].ready(id(40));
    expect(f.owner.getSnapshot().connection).toBe('ready');
    expect(f.owner.getSnapshot().error).toBeNull();
  });
  it('restores an unchanged incoming ring after foreground re-admission without capture', async () => {
    login(other);
    const f = fixture();
    await flush();
    f.socket.emit({ type: 'call.state.v1', call: call() });
    expect(f.owner.getSnapshot().incoming).toBe(true);
    f.owner.suspend();
    expect(f.owner.getSnapshot().incoming).toBe(false);
    f.owner.resume();
    f.sockets[1].ready(id(40));
    f.sockets[1].emit({ type: 'call.state.v1', call: call() });
    expect(f.owner.getSnapshot().incoming).toBe(true);
    expect(f.devices.factory).not.toHaveBeenCalled();
    expect(f.sockets[1].commands('call.accept.v1')).toHaveLength(0);
  });
  it('logout and same-user login replacement close resources synchronously', async () => {
    const f = fixture();
    await flush();
    f.owner.start(id(21));
    f.ack('call.start.v1');
    f.socket.emit({ type: 'call.state.v1', call: active() });
    await flush();
    login(me, id(90));
    expect(f.devices.device.close).toHaveBeenCalledOnce();
    expect(f.socket.close).toHaveBeenCalled();
    expect(f.owner.getSnapshot().call).toBeNull();
  });
  it('does not revive terminal state or accept changed ownership at a newer revision', async () => {
    const f = fixture();
    await flush();
    f.socket.emit({ type: 'call.state.v1', call: ended() });
    f.socket.emit({ type: 'call.state.v1', call: active() });
    expect(f.owner.getSnapshot().call?.state).toBe('ended');
    f.socket.emit({
      type: 'call.state.v1',
      call: { ...active(), revision: 3 },
    });
    expect(f.socket.close).toHaveBeenCalled();
  });
  it('rejection racing acceptance displays the winning state and never captures', async () => {
    login(other);
    const f = fixture();
    await flush();
    f.socket.emit({ type: 'call.state.v1', call: call() });
    f.owner.reject();
    f.ack('call.reject.v1', active());
    await flush();
    expect(f.owner.getSnapshot().call?.state).toBe('active');
    expect(f.devices.factory).not.toHaveBeenCalled();
  });
  it('ignores signals for another endpoint and duplicate control revisions', async () => {
    const f = fixture();
    await flush();
    f.owner.start(id(21));
    f.ack('call.start.v1');
    f.socket.emit({ type: 'call.state.v1', call: active() });
    await flush();
    f.socket.emit({ type: 'call.state.v1', call: active() });
    f.socket.emit({
      type: 'call.signal.v1',
      call_id: id(20),
      revision: 1,
      source_endpoint: id(11),
      target_endpoint: id(90),
      signal: { type: 'answer', sdp: 'wrong' },
    });
    expect(f.devices.factory).toHaveBeenCalledOnce();
    expect(f.devices.peer.setRemoteDescription).not.toHaveBeenCalled();
  });
  it('uncertain timeout retires the socket without repeating start', async () => {
    const f = fixture();
    await flush();
    f.owner.start(id(21));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.socket.close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    f.sockets[1].ready(id(40));
    await flush();
    expect(f.socket.commands('call.start.v1')).toHaveLength(1);
    expect(f.sockets[1].commands('call.start.v1')).toHaveLength(0);
  });
  it('does not retire call reception when old negotiation is refused after hang-up', async () => {
    const f = fixture();
    await flush();
    const send = f.socket.send.getMockImplementation()!;
    f.socket.send.mockImplementation((raw) => {
      if (JSON.parse(raw).type !== 'call.signal.v1') send(raw);
    });
    f.owner.start(id(21));
    f.ack('call.start.v1');
    f.socket.emit({ type: 'call.state.v1', call: active() });
    await flush();
    const signal = f.socket.commands('call.signal.v1')[0];
    f.owner.end();
    f.socket.emit({
      type: 'call.error.v1',
      request_id: signal.request_id,
      code: 'conflict',
    });
    await flush();
    expect(f.owner.getSnapshot().connection).toBe('ready');
    expect(f.devices.device.close).toHaveBeenCalledOnce();
  });
  it('incoming ringing leaves server audio alone; explicit start replaces it', async () => {
    const serverLeft = vi.fn();
    const release = claimConversationAudio(serverLeft);
    const f = fixture();
    await flush();
    expect(serverLeft).not.toHaveBeenCalled();
    f.owner.start(id(21));
    expect(serverLeft).toHaveBeenCalledOnce();
    release();
    const newServerLeft = vi.fn();
    const releaseServer = claimConversationAudio(newServerLeft);
    expect(f.socket.close).toHaveBeenCalled(); // Cancels the still-uncertain start.
    releaseServer();
  });
});
