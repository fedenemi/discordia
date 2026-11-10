import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import { PublicProfile } from './PublicProfile';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock(
  'react-native',
  async () => (await import('../../../tests/nativePresentation')).nativePresentation,
);
vi.mock('../../components/ui/Avatar', () => ({
  Avatar: (props: object) => createElement('Avatar', props),
}));

const model = () => ({
  status: 'ready' as const,
  profile: {
    userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    displayName: 'Ada',
    avatarUrl: 'https://images.test/ada.png',
    description: 'Public biography',
    email: 'private@example.test',
    activityPreference: 'invisible',
    messages: ['private-message'],
  },
  servers: [
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      name: 'Shared community',
      iconUrl: null,
    },
  ],
  serversLoading: false,
  serversError: null,
  hasMore: false,
  refresh: vi.fn(),
  retryServers: vi.fn(),
  loadMore: vi.fn(),
});
function text(root: ReturnType<typeof createRoot>) {
  return root.container
    .queryAll(node => node.type === 'Text')
    .map(node => node.props.children)
    .flat(Infinity)
    .filter(value => typeof value === 'string')
    .join(' ');
}
function action(root: ReturnType<typeof createRoot>, label: string) {
  return root.container.queryAll(
    node => node.type === 'Pressable' && node.props.accessibilityLabel === label,
  )[0];
}

it('shows only public data and effective presence and binds accessible actions', async () => {
  const value = model(),
    close = vi.fn();
  const root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    root.render(
      <PublicProfile
        model={{ ...value, hasMore: true }}
        onClose={close}
        presenceStatus="do_not_disturb"
      />,
    ),
  );
  expect(root.container.queryAll(node => node.type === 'Avatar')[0].props.uri).toBe(
    'https://images.test/ada.png',
  );
  for (const value of ['Ada', 'Public biography', 'No molestar', 'Shared community'])
    expect(text(root)).toContain(value);
  for (const value of ['private@example.test', 'invisible', 'private-message'])
    expect(text(root)).not.toContain(value);
  await act(async () => action(root, 'Ver más servidores').props.onPress());
  await act(async () => action(root, 'Cerrar perfil').props.onPress());
  expect(value.loadMore).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});

it('separates unavailable target, errors and confirmed empty common communities', async () => {
  const value = model(),
    root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    root.render(
      <PublicProfile
        model={{ ...value, status: 'unavailable', profile: null, servers: [] }}
        onClose={vi.fn()}
      />,
    ),
  );
  expect(text(root)).toContain('Perfil no disponible.');
  expect(text(root)).not.toContain('Ada');
  await act(async () =>
    root.render(
      <PublicProfile
        model={{ ...value, servers: [], serversError: 'unavailable' }}
        onClose={vi.fn()}
      />,
    ),
  );
  expect(text(root)).not.toContain('No comparten servidores.');
  await act(async () => action(root, 'Reintentar servidores').props.onPress());
  expect(value.retryServers).toHaveBeenCalledOnce();
  await act(async () =>
    root.render(<PublicProfile model={{ ...value, servers: [] }} onClose={vi.fn()} />),
  );
  expect(text(root)).toContain('No comparten servidores.');
  expect(text(root)).toContain('Estado no disponible');
  await act(async () => root.unmount());
});
