import { act } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession, ServerError } from '@discordia/shared';
import { session } from '../../../../../packages/shared/src/roles/testFixtures';
import { LeaveServer } from './LeaveServer';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const server = {
  id: 'server',
  name: 'La Taberna',
  ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
};
const member = {
  serverId: server.id,
  membershipId: 'confirmed-incarnation',
  isOwner: false,
};
let view: Root;
beforeEach(() => setActiveSession(session));
afterEach(async () => {
  await act(async () => view?.unmount());
  clearActiveSession();
});
async function show(owner = false) {
  const adapter = {
    current: vi.fn().mockResolvedValue({ ...member, isOwner: owner }),
    leave: vi.fn().mockResolvedValue(undefined),
  };
  const departed = vi.fn();
  view = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    view.render(<LeaveServer server={server} adapter={adapter} departed={departed} />),
  );
  await press('Salir del servidor');
  return { adapter, departed };
}
function button(title: string) {
  return view.container
    .queryAll(node => node.type === 'Pressable')
    .find(node =>
      node
        .queryAll(child => child.type === 'Text')
        .some(child => child.children.join('') === title),
    );
}
function modal() {
  return view.container.queryAll(node => node.type === 'Modal');
}
async function press(title: string) {
  await act(async () => button(title)!.props.onPress());
}
it('lets the member cancel without deleting and describes the consequence', async () => {
  const { adapter } = await show();
  expect(
    view.container.queryAll(
      node => node.type === 'Text' && node.children.join('') === '¿Salir de La Taberna?',
    ),
  ).toHaveLength(1);
  expect(button('Confirmar salida')).toBeDefined();
  await press('Cancelar');
  expect(modal()).toHaveLength(0);
  expect(adapter.leave).not.toHaveBeenCalled();
});
it('shows an owner restriction without offering confirmation', async () => {
  const { adapter } = await show(true);
  expect(button('Confirmar salida')).toBeUndefined();
  expect(
    view.container
      .queryAll(node => node.props.accessibilityRole === 'alert')[0]
      .children.join(''),
  ).toContain('transferencia de propiedad');
  expect(adapter.leave).not.toHaveBeenCalled();
});
it('locks the native sheet during DELETE and checks an uncertain outcome without replay', async () => {
  const { adapter, departed } = await show();
  let reject!: (error: unknown) => void;
  adapter.leave.mockImplementationOnce(
    () =>
      new Promise((_resolve, no) => {
        reject = no;
      }),
  );
  act(() => button('Confirmar salida')!.props.onPress());
  expect(button('Cancelar')!.props.disabled).toBe(true);
  await act(async () => modal()[0].props.onRequestClose());
  expect(modal()).toHaveLength(1);
  await act(async () => reject(new ServerError('Resultado incierto.', true)));
  adapter.current.mockResolvedValueOnce(null);
  await press('Comprobar membresía');
  expect(departed).toHaveBeenCalledTimes(1);
  expect(adapter.leave).toHaveBeenCalledExactlyOnceWith(
    server.id,
    member.membershipId,
    expect.any(AbortSignal),
  );
});
