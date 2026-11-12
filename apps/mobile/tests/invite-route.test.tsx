import { act } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { clearActiveSession } from '@discordia/shared';

import InviteRoute from '../src/app/invite';
import {
  clearNativeInvitation,
  readNativeInvitation,
} from '../src/core/nativeInvitation';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const token = 'a'.repeat(43);
const mocks = vi.hoisted(() => ({
  url: `discordia://invite#token=${'a'.repeat(43)}` as string | null,
  replace: vi.fn(),
  push: vi.fn(),
  screen: vi.fn((_props: unknown) => null),
  clearInitialURL: vi.fn(() => {
    mocks.url = null;
  }),
  redeem: vi.fn(),
  retryMetadata: vi.fn(),
}));

vi.mock('@discordia/shared', async importOriginal => ({
  ...(await importOriginal<typeof import('@discordia/shared')>()),
  useServerMetadataSession: () => ({
    coordinator: { retry: mocks.retryMetadata },
  }),
}));

vi.mock('expo-router', () => ({ router: { replace: mocks.replace, push: mocks.push } }));
vi.mock('expo-linking', () => ({
  useLinkingURL: () => mocks.url,
  clearInitialURL: mocks.clearInitialURL,
}));
vi.mock('../src/core/mobileInvitationRedemption', () => ({
  mobileInvitationRedemption: mocks.redeem,
}));
vi.mock('../src/features/servers/JoinInvitationScreen', () => ({
  JoinInvitationScreen: mocks.screen,
}));

afterEach(() => {
  clearNativeInvitation();
  clearActiveSession();
  mocks.url = `discordia://invite#token=${token}`;
  vi.clearAllMocks();
});

it('strips the native fragment, retains the bearer through login, and opens the joined server', async () => {
  const first = createRoot();
  await act(async () => first.render(<InviteRoute />));
  expect(mocks.clearInitialURL).toHaveBeenCalledOnce();
  expect(mocks.replace).toHaveBeenCalledWith('/invite');
  expect(readNativeInvitation()).toBe(token);
  await act(async () => first.unmount());

  const remounted = createRoot();
  await act(async () => remounted.render(<InviteRoute />));
  const props = mocks.screen.mock.lastCall?.[0] as Record<string, unknown>;
  expect(props.token).toBe(token);
  expect(props.loginKey).toBeUndefined();
  await act(async () => (props.onLogin as () => void)());
  expect(mocks.replace).toHaveBeenLastCalledWith('/');
  expect(readNativeInvitation()).toBe(token);
  const serverId = '71ee01ef-ea66-4631-aa56-e8ffdc9ca65c';
  await act(async () => (props.onJoined as (id: string) => void)(serverId));
  expect(mocks.replace).toHaveBeenLastCalledWith({
    pathname: '/home',
    params: { server: serverId },
  });
  expect(readNativeInvitation()).toBeUndefined();
  expect(mocks.retryMetadata).toHaveBeenCalledExactlyOnceWith(serverId);
  await act(async () => remounted.unmount());
});

it('rejects a malformed link without reviving a previous bearer', async () => {
  mocks.url = 'discordia://invite#token=bad';
  const view = createRoot();
  await act(async () => view.render(<InviteRoute />));
  expect(mocks.screen.mock.lastCall?.[0]).toMatchObject({ token: undefined });
  expect(readNativeInvitation()).toBeUndefined();
  expect(mocks.replace).toHaveBeenCalledWith('/invite');
  await act(async () => view.unmount());
});
