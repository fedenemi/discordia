import { act } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  PresenceProvider,
  type PresenceSession,
} from '@discordia/shared';
import { login } from '../../../../packages/shared/src/directMessages/fixtures.test-support';
import { ActivityTextInput } from '../components/ui/ActivityTextInput';
import { bindMobilePresenceLifecycle, MobilePresenceActivity } from './MobilePresence';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let view: Root | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  clearActiveSession();
  vi.restoreAllMocks();
});
it('closes only the native lease in background and resumes in foreground', () => {
  let changed!: (state: AppStateStatus) => void;
  const remove = vi.fn();
  vi.mocked(AppState.addEventListener).mockImplementation((_event, callback) => {
    changed = callback;
    return { remove };
  });
  const owner = { setForeground: vi.fn(), suspend: vi.fn(), resume: vi.fn() };
  const cleanup = bindMobilePresenceLifecycle(owner as unknown as PresenceSession);
  changed('background');
  changed('inactive');
  changed('active');
  expect(owner.suspend).toHaveBeenCalledTimes(2);
  expect(owner.setForeground).toHaveBeenLastCalledWith(true);
  cleanup();
  expect(remove).toHaveBeenCalledOnce();
});
it('observes touches and keyboard edits without consuming input callbacks or content', async () => {
  login();
  let owner!: PresenceSession;
  const bind = (value: PresenceSession) => {
    owner = value;
    return () => {};
  };
  const adapter = { connect: vi.fn(() => ({ send: vi.fn(), close: vi.fn() })) };
  const onChangeText = vi.fn();
  view = createRoot();
  await act(async () =>
    view!.render(
      <PresenceProvider adapter={adapter} bindLifecycle={bind}>
        <MobilePresenceActivity>
          <ActivityTextInput accessibilityLabel="Draft" onChangeText={onChangeText} />
        </MobilePresenceActivity>
      </PresenceProvider>,
    ),
  );
  const interaction = vi.spyOn(owner, 'recordActivity');
  const input = view.container.queryAll(node => node.type === 'TextInput')[0];
  await act(async () => input.props.onChangeText('private draft'));
  expect(interaction).toHaveBeenCalledExactlyOnceWith();
  expect(onChangeText).toHaveBeenCalledWith('private draft');
  const wrapper = view.container.queryAll(
    node => node.type === 'View' && !!node.props.onTouchStart,
  )[0];
  expect(wrapper.props.onStartShouldSetResponder).toBeUndefined();
  // Touch callbacks were bound before the spy; they remain the owner's original dirty-bit action.
  await act(async () => {
    wrapper.props.onTouchStart();
    wrapper.props.onTouchMove();
  });
});
