import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  PrivateCallsProvider,
  type PrivateCallOptions,
} from '@discordia/shared';
import {
  FakeCallSocket,
  call,
  deviceFixture,
  endpoint,
  id,
  login,
  other,
} from '../../../../../packages/shared/src/privateCalls/fixtures.test-support';
import { MobileCallPanel, PrivateCallButton } from './PrivateCallPanel';
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock(
  'react-native',
  async () => (await import('../../../tests/nativePresentation')).nativePresentation,
);
vi.mock('../servers/ServerControls', () => ({
  ServerButton: (props: object) => createElement('ServerButton', props),
}));
afterEach(clearActiveSession);
it('keeps accessible incoming actions session-wide and stops capture when hung up', async () => {
  login(other);
  const socket = new FakeCallSocket(),
    d = deviceFixture();
  let next = 100;
  const options: PrivateCallOptions = {
    base: 'https://gateway.example',
    open: () => socket as unknown as WebSocket,
    createId: () => id(next++),
    refresh: vi.fn(async () => {}),
    audio: d.factory,
  };
  const names = vi.fn(async () => new Map());
  const root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    root.render(
      <PrivateCallsProvider
        options={options}
        bindLifecycle={owner => {
          owner.resume();
          return () => {};
        }}>
        <PrivateCallButton conversationId={id(21)} name="Ana" />
        <MobileCallPanel names={names} />
      </PrivateCallsProvider>,
    ),
  );
  await act(async () => {
    socket.ready();
    socket.emit({ type: 'call.state.v1', call: call({ caller_endpoint: id(12) }) });
  });
  const button = (title: string) =>
    root.container.queryAll(
      node => node.type === 'ServerButton' && node.props.title === title,
    )[0];
  expect(button('Aceptar llamada')).toBeTruthy();
  expect(button('Rechazar llamada')).toBeTruthy();
  expect(d.factory).not.toHaveBeenCalled();
  await act(async () => button('Aceptar llamada').props.onPress());
  const request = socket.commands('call.accept.v1')[0];
  await act(async () =>
    socket.emit({
      type: 'call.ack.v1',
      request_id: request.request_id,
      call: call({
        caller_endpoint: id(12),
        callee_endpoint: endpoint,
        state: 'active',
        revision: 1,
      }),
    }),
  );
  expect(d.factory).toHaveBeenCalledOnce();
  await act(async () => button('Silenciar micrófono').props.onPress());
  expect(button('Activar micrófono').props.selected).toBe(true);
  await act(async () => button('Ampliar llamada').props.onPress());
  const expanded = root.container.queryAll(node => node.type === 'Modal')[0];
  expect(expanded).toBeTruthy();
  expect(button('Minimizar')).toBeTruthy();
  await act(async () => expanded.props.onRequestClose());
  expect(button('Ampliar llamada')).toBeTruthy();
  expect(d.factory).toHaveBeenCalledOnce();
  expect(d.device.close).not.toHaveBeenCalled();
  await act(async () => button('Colgar llamada').props.onPress());
  expect(d.device.close).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
  expect(socket.close).toHaveBeenCalled();
});
