import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LiveGatewayProvider } from '../live/LiveGatewayProvider';
import { fakeLiveGateway } from '../live/liveGateway.test-support';
import { LiveProfileRefresh } from './LiveProfileRefresh';
import { subscribeToProfileRefresh } from './profileRefresh';

afterEach(cleanup);

it('forces one coalesced summary re-read per burst of profile events', async () => {
  const live = fakeLiveGateway();
  const listener = vi.fn();
  const stop = subscribeToProfileRefresh(listener);
  render(
    <LiveGatewayProvider gateway={live.gateway}>
      <LiveProfileRefresh />
    </LiveGatewayProvider>,
  );
  await act(async () => {
    live.emit('user.profile.updated', { user_id: 'user-1' });
    live.emit('user.profile.updated', { user_id: 'user-2' });
    live.emit('server.role.updated');
  });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener).toHaveBeenCalledWith(true);
  await act(async () => live.resync());
  expect(listener).toHaveBeenCalledTimes(2);
  stop();
});
