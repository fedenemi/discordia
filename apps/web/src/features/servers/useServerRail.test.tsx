import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PointerEvent } from 'react';
import { useServerRail } from './useServerRail';

let preference: () => void;
let reduced = false;
beforeEach(() => {
  vi.useFakeTimers();
  reduced = false;
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return reduced;
    },
    addEventListener: (_name: string, callback: () => void) => {
      preference = callback;
    },
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function pointer(x: number, y = 0, type = 'touch') {
  return {
    clientX: x,
    clientY: y,
    pointerType: type,
    pointerId: 1,
    currentTarget: { setPointerCapture: vi.fn(), contains: () => false },
  } as unknown as PointerEvent<HTMLElement>;
}

describe('server rail presentation', () => {
  it('starts collapsed, expands on hover and leaves without shifting routes', () => {
    const { result } = renderHook(() => useServerRail(''));
    expect(result.current.expanded).toBe(false);
    act(() => result.current.events.onPointerEnter(pointer(0, 0, 'mouse')));
    expect(result.current.expanded).toBe(true);
    act(() => result.current.events.onPointerLeave(pointer(0, 0, 'mouse')));
    expect(result.current.expanded).toBe(false);
  });
  it('navigates once after press feedback and collapses only when the selected server changes', () => {
    const action = vi.fn();
    const { result, rerender } = renderHook(
      ({ route }) => useServerRail(route),
      { initialProps: { route: '' } },
    );
    act(() => result.current.events.onPointerEnter(pointer(0, 0, 'mouse')));
    act(() => {
      result.current.select('one', action);
      result.current.select('two', action);
    });
    expect(result.current.pressing).toBe('one');
    act(() => vi.advanceTimersByTime(119));
    expect(action).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(action).toHaveBeenCalledOnce();
    expect(result.current.expanded).toBe(true);
    rerender({ route: 'server/one' });
    expect(result.current.expanded).toBe(false);
    act(() => result.current.events.onPointerEnter(pointer(0, 0, 'mouse')));
    expect(result.current.expanded).toBe(false);
    act(() => result.current.events.onPointerLeave(pointer(0, 0, 'mouse')));
    act(() => result.current.events.onPointerEnter(pointer(0, 0, 'mouse')));
    expect(result.current.expanded).toBe(true);
    act(() => vi.runAllTimers());
    expect(action).toHaveBeenCalledOnce();
  });
  it('allows direct taps without expanding first', () => {
    const action = vi.fn();
    const { result } = renderHook(() => useServerRail(''));
    act(() => result.current.select('one', action));
    act(() => vi.advanceTimersByTime(300));
    expect(action).toHaveBeenCalledOnce();
    expect(result.current.expanded).toBe(false);
  });
  it('ignores vertical and ambiguous drags, claims horizontal swipes and prevents their click', () => {
    const { result } = renderHook(() => useServerRail(''));
    act(() => {
      result.current.events.onPointerDown(pointer(20));
      result.current.events.onPointerMove(pointer(25, 35));
      result.current.events.onPointerUp(pointer(100, 60));
    });
    expect(result.current.expanded).toBe(false);
    act(() => {
      result.current.events.onPointerDown(pointer(20));
      result.current.events.onPointerMove(pointer(50, 25));
      result.current.events.onPointerUp(pointer(80, 30));
    });
    expect(result.current.expanded).toBe(false);
    act(() => {
      result.current.events.onPointerDown(pointer(20));
      result.current.events.onPointerMove(pointer(45, 3));
      result.current.events.onPointerUp(pointer(100, 8));
    });
    expect(result.current.expanded).toBe(true);
    const click = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
    result.current.events.onClickCapture(click as never);
    expect(click.preventDefault).toHaveBeenCalledOnce();
    act(() => {
      result.current.events.onPointerDown(pointer(100));
      result.current.events.onPointerMove(pointer(75));
      result.current.events.onPointerUp(pointer(20));
    });
    expect(result.current.expanded).toBe(false);
  });
  it('discards a cancelled swipe and retires pending navigation on route replacement', () => {
    const action = vi.fn();
    const { result, rerender } = renderHook(
      ({ route }) => useServerRail(route),
      { initialProps: { route: '' } },
    );
    act(() => {
      result.current.events.onPointerDown(pointer(20));
      result.current.events.onPointerMove(pointer(60));
      result.current.events.onPointerCancel();
      result.current.events.onPointerUp(pointer(100));
    });
    expect(result.current.expanded).toBe(false);
    act(() => result.current.events.onPointerDown(pointer(0)));
    act(() => result.current.select('one', action));
    rerender({ route: 'server/two' });
    act(() => vi.runAllTimers());
    expect(action).not.toHaveBeenCalled();
  });
  it('flushes an accepted click immediately when reduced motion changes live', () => {
    const action = vi.fn();
    const { result } = renderHook(() => useServerRail(''));
    act(() => result.current.select('one', action));
    act(() => {
      reduced = true;
      preference();
    });
    expect(action).toHaveBeenCalledOnce();
    act(() => vi.runAllTimers());
    expect(action).toHaveBeenCalledOnce();
  });
  it('does not navigate after unmount', () => {
    const action = vi.fn();
    const { result, unmount } = renderHook(() => useServerRail(''));
    act(() => result.current.select('one', action));
    unmount();
    act(() => vi.runAllTimers());
    expect(action).not.toHaveBeenCalled();
  });
});

it('allows a fresh hover after keyboard dismissal while the pointer was outside', () => {
  const { result } = renderHook(() => useServerRail(''));
  act(() => result.current.expand());
  act(() => result.current.close());
  act(() => result.current.events.onPointerEnter(pointer(0, 0, 'mouse')));
  expect(result.current.expanded).toBe(true);
});

it('closes a pointer-expanded rail when Escape is pressed outside the panel', () => {
  const { result } = renderHook(() => useServerRail(''));
  act(() => result.current.events.onPointerEnter(pointer(0, 0, 'mouse')));
  act(() =>
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
  expect(result.current.expanded).toBe(false);
});

it('leaves Escape to an open native dialog before dismissing the rail', () => {
  const dialog = document.createElement('dialog');
  dialog.setAttribute('open', '');
  document.body.append(dialog);
  const { result } = renderHook(() => useServerRail(''));
  act(() => result.current.expand());
  act(() =>
    dialog.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
  expect(result.current.expanded).toBe(true);
  dialog.remove();
});
