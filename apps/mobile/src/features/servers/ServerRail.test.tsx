import { act, createElement, useEffect, type PropsWithChildren } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useServerRail } from './useServerRail';
import { ServerRail } from './ServerRail';

const native = vi.hoisted(() => ({
  scopes: vi.fn(),
  reduced: false,
  gesture: {} as Record<string, Function>,
  back: undefined as (() => boolean) | undefined,
  remove: vi.fn(),
  blur: undefined as (() => void) | undefined,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('expo-router', () => ({
  useFocusEffect: (callback: () => (() => void) | void) => {
    useEffect(() => {
      native.blur = callback() || undefined;
      return native.blur;
    }, [callback]);
  },
}));
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  const host = (name: string) =>
    function Host({ children, ...props }: PropsWithChildren) {
      return createElement(name, props, children);
    };
  return {
    ...nativePresentation,
    Text: host('Text'),
    View: host('View'),
    Image: host('Image'),
    ScrollView: host('ScrollView'),
    StyleSheet: { create: (style: unknown) => style },
    useWindowDimensions: () => ({ width: 390, height: 800 }),
    BackHandler: {
      addEventListener: (_event: string, callback: () => boolean) => {
        native.back = callback;
        return { remove: native.remove };
      },
    },
    PanResponder: {
      create: (config: Record<string, Function>) => {
        native.gesture = config;
        return { panHandlers: config };
      },
    },
  };
});
vi.mock('../../components/ui/motion', () => ({
  useMotionPreference: () => native.reduced,
}));
vi.mock('./railMotion', () => ({ useRailTransform: () => ({}) }));
vi.mock('../../components/ui/MotionPressable', () => ({
  MotionPressable: ({ children, ...props }: PropsWithChildren) =>
    createElement('Pressable', props, children),
}));
vi.mock('./DashboardReveal', () => ({
  DashboardReveal: ({ children, ...props }: PropsWithChildren) =>
    createElement('Reveal', props, children),
}));
vi.mock('@discordia/shared', async importOriginal => ({
  ...(await importOriginal<object>()),
  useServerMetadataScopes: native.scopes,
  useOwnProfile: () => ({
    state: {
      status: 'ready',
      profile: { displayName: 'Alex', avatarUrl: '/avatar.png' },
    },
  }),
}));

let rail: ReturnType<typeof useServerRail>;
let route = '';
let root: Root;
function Probe() {
  const current = useServerRail(route);
  useEffect(() => {
    rail = current;
  });
  return null;
}
beforeEach(async () => {
  vi.useFakeTimers();
  native.reduced = false;
  native.back = undefined;
  route = '';
  root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => root.render(<Probe />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('Android server rail', () => {
  it('leaves vertical and diagonal gestures to scrolling and accepts horizontal gestures only', async () => {
    const claim = native.gesture.onMoveShouldSetPanResponderCapture;
    expect(claim(null, { dx: 8, dy: 60 })).toBe(false);
    expect(claim(null, { dx: 22, dy: 20 })).toBe(false);
    expect(claim(null, { dx: 11, dy: 0 })).toBe(false);
    native.gesture.onStartShouldSetPanResponderCapture();
    expect(claim(null, { dx: 30, dy: 4 })).toBe(true);
    await act(async () => native.gesture.onPanResponderRelease(null, { dx: 49 }));
    expect(rail.expanded).toBe(true);
    await act(async () => native.gesture.onPanResponderRelease(null, { dx: -49 }));
    expect(rail.expanded).toBe(false);
  });
  it('opens directly from a compact icon, preserving compression/collapse/navigation order', async () => {
    const open = vi.fn();
    expect(rail.expanded).toBe(false);
    await act(async () => {
      rail.select('one', open);
      rail.select('two', open);
    });
    expect(rail.pressing).toBe('one');
    await act(async () => vi.advanceTimersByTime(299));
    expect(open).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    expect(open).toHaveBeenCalledOnce();
    expect(rail.expanded).toBe(false);
  });
  it('consumes Back for expansion before underlying management or route navigation', async () => {
    await act(async () => rail.expand());
    expect(rail.expanded).toBe(true);
    await act(async () => expect(native.back?.()).toBe(true));
    expect(rail.expanded).toBe(false);
    expect(native.remove).toHaveBeenCalledOnce();
  });
  it('flushes navigation on a live reduced-motion change and retires it on route replacement', async () => {
    const open = vi.fn();
    await act(async () => rail.select('one', open));
    native.reduced = true;
    await act(async () => root.render(<Probe />));
    expect(open).toHaveBeenCalledOnce();
    native.reduced = false;
    await act(async () => root.render(<Probe />));
    await act(async () => rail.select('two', open));
    route = 'server/three';
    await act(async () => root.render(<Probe />));
    await act(async () => vi.runAllTimers());
    expect(open).toHaveBeenCalledOnce();
  });
  it('keeps create/account outside the scrolling list and opens the existing actions', async () => {
    const create = vi.fn(),
      profile = vi.fn(),
      open = vi.fn();
    const list = {
      data: [
        {
          id: 'one',
          name: 'Una comunidad',
          ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        },
      ],
      loading: false,
      loadingMore: false,
      error: '',
      nextCursor: null,
      retry: vi.fn(),
      loadMore: vi.fn(),
    };
    const unread = {
      snapshots: {},
      loading: false,
      error: '',
      health: 'live' as const,
      retry: vi.fn(),
      markingAll: false,
      markAllError: '',
      markAll: vi.fn(),
    };
    await act(async () =>
      root.render(
        <ServerRail
          rail={rail}
          list={list}
          unread={unread}
          user={{ displayName: 'Alex', email: 'alex@example.test' }}
          open={open}
          create={create}
          profile={profile}
        />,
      ),
    );
    const scroll = root.container.queryAll(node => node.type === 'ScrollView')[0];
    expect(native.scopes).toHaveBeenLastCalledWith(['one']);
    expect(
      scroll.queryAll(node => node.props.accessibilityLabel === 'Crear servidor'),
    ).toHaveLength(0);
    const button = (label: string) =>
      root.container.queryAll(
        node => node.type === 'Pressable' && node.props.accessibilityLabel === label,
      )[0];
    await act(async () => button('Crear servidor').props.onPress());
    expect(create).toHaveBeenCalledOnce();
    await act(async () => button('Mi perfil: Alex').props.onPress());
    expect(profile).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
  });
});

it('cancels an accepted click when another native route takes focus', async () => {
  const open = vi.fn();
  await act(async () => {
    rail.expand();
    rail.select('one', open);
  });
  await act(async () => native.blur?.());
  await act(async () => vi.runAllTimers());
  expect(open).not.toHaveBeenCalled();
  expect(rail.expanded).toBe(false);
});
