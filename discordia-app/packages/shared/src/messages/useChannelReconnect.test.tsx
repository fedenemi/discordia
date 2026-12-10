import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveGatewayProvider } from '../live/LiveGatewayProvider';
import type {
  LiveDispatch,
  LiveGateway,
  LiveResync,
} from '../live/liveGateway';
import type { ChannelConnectionStatus } from './channelMessages';
import { useChannelReconnect } from './useChannelReconnect';

const SERVER = 'server-1';

function fakeGateway() {
  const events = new Map<string, Set<(dispatch: LiveDispatch) => void>>();
  const resyncs = new Set<(resync: LiveResync) => void>();
  const gateway = {
    start: () => () => undefined,
    status: () => 'live',
    onStatus: () => () => undefined,
    onEvent(event: string, handler: (dispatch: LiveDispatch) => void) {
      const handlers = events.get(event) ?? new Set();
      events.set(event, handlers.add(handler));
      return () => handlers.delete(handler);
    },
    onResync(handler: (resync: LiveResync) => void) {
      resyncs.add(handler);
      return () => resyncs.delete(handler);
    },
  } as unknown as LiveGateway;
  return {
    gateway,
    emit: (event: string, serverId = SERVER) =>
      events
        .get(event)
        ?.forEach((handler) =>
          handler({ event, serverId, data: {} } as LiveDispatch),
        ),
    resync: () =>
      resyncs.forEach((handler) => handler({ all: true } as LiveResync)),
  };
}

type State = {
  status: ChannelConnectionStatus;
  forbidden?: boolean;
  retryable?: boolean;
};

function render(initial: State, delays?: readonly number[]) {
  const retry = vi.fn();
  const live = fakeGateway();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <LiveGatewayProvider gateway={live.gateway}>{children}</LiveGatewayProvider>
  );
  const view = renderHook(
    (state: State) =>
      useChannelReconnect(
        {
          status: state.status,
          error: state.status === 'connected' ? '' : 'failure',
          forbidden: state.forbidden ?? false,
          retryable: state.retryable ?? false,
          retry,
        },
        SERVER,
        'server-1:channel-1',
        delays,
      ),
    { initialProps: initial, wrapper },
  );
  return { ...view, retry, live };
}

const lost: State = { status: 'error', retryable: true };

describe('useChannelReconnect', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('retries a lost connection with backoff and hides the error meanwhile', () => {
    const { result, retry } = render(lost, [100, 300]);
    expect(result.current).toMatchObject({
      status: 'connecting',
      error: '',
      reconnecting: true,
    });
    act(() => void vi.advanceTimersByTime(99));
    expect(retry).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(299));
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(1));
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it('offers the manual retry only after the automatic attempts are spent', () => {
    const { result, retry } = render(lost, [100]);
    act(() => void vi.advanceTimersByTime(100));
    expect(result.current).toMatchObject({
      status: 'error',
      error: 'failure',
      reconnecting: false,
    });
    act(() => void vi.advanceTimersByTime(60_000));
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => result.current.retry());
    expect(retry).toHaveBeenCalledTimes(2);
    expect(result.current.reconnecting).toBe(true);
  });

  it('starts the backoff again after a successful connection', () => {
    const { result, retry, rerender } = render(lost, [100]);
    act(() => void vi.advanceTimersByTime(100));
    rerender({ status: 'connected' });
    rerender(lost);
    expect(result.current.reconnecting).toBe(true);
    act(() => void vi.advanceTimersByTime(100));
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it('never retries a refusal on a timer', () => {
    const { result, retry } = render(
      { status: 'error', forbidden: true },
      [100],
    );
    act(() => void vi.advanceTimersByTime(60_000));
    expect(retry).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ status: 'error', error: 'failure' });
  });

  it('asks again when a live event says the member access may have changed', () => {
    const { retry, live } = render({ status: 'error', forbidden: true }, [100]);
    act(() => live.emit('server.member.mute_updated', 'another-server'));
    expect(retry).not.toHaveBeenCalled();
    act(() => live.emit('server.member.mute_updated'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('reconnects an exhausted connection when the session socket recovers', () => {
    const { retry, live } = render(lost, []);
    act(() => live.resync());
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('leaves a healthy connection and a missing channel alone on live events', () => {
    const healthy = render({ status: 'connected' }, [100]);
    act(() => healthy.live.resync());
    expect(healthy.retry).not.toHaveBeenCalled();
    const missing = render({ status: 'error' }, [100]);
    act(() => missing.live.resync());
    act(() => void vi.advanceTimersByTime(60_000));
    expect(missing.retry).not.toHaveBeenCalled();
  });
});
