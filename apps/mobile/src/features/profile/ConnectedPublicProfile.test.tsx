import { act, createElement, useEffect, type PropsWithChildren } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import { session } from '../../../../../scripts/memberRolesPanel.fixtures';
import { PublicProfileProvider, PublicProfileTrigger } from './ConnectedPublicProfile';
import { DirectMessages } from '../directMessages/DirectMessages';
import {
  directProfileFixture,
  publicReaderFixture,
  publicTarget,
} from '../../../../../packages/shared/src/profile/publicProfile.test-support';

const lifecycle = vi.hoisted(() => ({
  listener: undefined as ((state: string) => void) | undefined,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  return {
    ...nativePresentation,
    AppState: {
      currentState: 'active',
      addEventListener: vi.fn((_event: string, callback: (state: string) => void) => {
        lifecycle.listener = callback;
        return { remove: vi.fn() };
      }),
    },
  };
});
vi.mock('../../components/ui/MotionModal', () => ({
  MotionModal: ({
    visible = true,
    children,
    ...props
  }: PropsWithChildren<{ visible?: boolean }>) =>
    visible ? createElement('Modal', props, children) : null,
}));
vi.mock('../../components/ui/Avatar', () => ({ Avatar: () => null }));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const target = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const reader = () => ({
  readProfile: vi.fn().mockResolvedValue({
    userId: target,
    displayName: 'Ada',
    avatarUrl: null,
    description: 'Public biography',
  }),
  readMutualServers: vi.fn().mockResolvedValue({ servers: [], nextCursor: null }),
});
const biography = (root: ReturnType<typeof createRoot>) =>
  root.container.queryAll(
    node => node.type === 'Text' && node.props.children === 'Public biography',
  );
beforeEach(() => setActiveSession(session));
afterEach(clearActiveSession);

it('opens the target account, retires background data and handles native back dismissal', async () => {
  const adapter = reader(),
    root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    root.render(
      <PublicProfileProvider adapter={adapter}>
        <PublicProfileTrigger userId={target} label="Ver perfil de Ada">
          Ada
        </PublicProfileTrigger>
      </PublicProfileProvider>,
    ),
  );
  const trigger = root.container.queryAll(
    node =>
      node.type === 'Pressable' && node.props.accessibilityLabel === 'Ver perfil de Ada',
  )[0];
  await act(async () => trigger.props.onPress());
  expect(adapter.readProfile.mock.calls[0][0]).toBe(target);
  expect(adapter.readMutualServers.mock.calls[0][0]).toBe(target);
  expect(biography(root)).toHaveLength(1);
  await act(async () => lifecycle.listener?.('background'));
  expect(biography(root)).toHaveLength(0);
  await act(async () => lifecycle.listener?.('active'));
  expect(adapter.readProfile).toHaveBeenCalledTimes(2);
  expect(biography(root)).toHaveLength(1);
  const modal = root.container.queryAll(node => node.type === 'Modal')[0];
  await act(async () => modal.props.onRequestClose());
  expect(biography(root)).toHaveLength(0);
  await act(async () => root.unmount());
});

it('the real native DM header opens the selected public account', async () => {
  const adapter = publicReaderFixture(),
    root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    root.render(
      <PublicProfileProvider adapter={adapter}>
        <DirectMessages model={directProfileFixture()} />
      </PublicProfileProvider>,
    ),
  );
  const trigger = root.container.queryAll(
    node =>
      node.type === 'Pressable' &&
      /^Ver perfil/.test(node.props.accessibilityLabel ?? ''),
  )[0];
  await act(async () => trigger.props.onPress());
  expect(adapter.readProfile.mock.calls[0][0]).toBe(publicTarget);
  expect(biography(root)).toHaveLength(1);
  await act(async () => root.unmount());
});

it('retires route-owned selection without remounting its root children or reopening on return', async () => {
  const adapter = reader(),
    root = createRoot({ textComponentTypes: ['Text'] });
  let mounts = 0,
    unmounts = 0;
  function Child() {
    useEffect(() => {
      mounts += 1;
      return () => {
        unmounts += 1;
      };
    }, []);
    return null;
  }
  const view = (routeKey: string) => (
    <PublicProfileProvider adapter={adapter} routeKey={routeKey}>
      <Child />
      <PublicProfileTrigger userId={target} label="Ver perfil de Ada">
        Ada
      </PublicProfileTrigger>
    </PublicProfileProvider>
  );
  await act(async () => root.render(view('/first')));
  const trigger = root.container.queryAll(
    node =>
      node.type === 'Pressable' && node.props.accessibilityLabel === 'Ver perfil de Ada',
  )[0];
  await act(async () => trigger.props.onPress());
  expect(biography(root)).toHaveLength(1);
  await act(async () => root.render(view('/second')));
  expect(biography(root)).toHaveLength(0);
  await act(async () => root.render(view('/first')));
  expect(biography(root)).toHaveLength(0);
  expect(adapter.readProfile).toHaveBeenCalledOnce();
  expect(mounts).toBe(1);
  expect(unmounts).toBe(0);
  await act(async () => root.unmount());
  expect(unmounts).toBe(1);
});
