import { afterEach, expect, it, vi } from 'vitest';
import type { PresenceSession } from '@discordia/shared';
import { bindWebPresenceLifecycle } from './webPresence';
afterEach(() => vi.restoreAllMocks());
it('records interaction, retains hidden leases and removes all listeners on teardown', () => {
  const owner = {
    recordActivity: vi.fn(),
    setForeground: vi.fn(),
    suspend: vi.fn(),
    resume: vi.fn(),
  };
  const cleanup = bindWebPresenceLifecycle(owner as unknown as PresenceSession);
  for (const event of [
    'keydown',
    'pointerdown',
    'pointermove',
    'scroll',
    'input',
  ])
    document.dispatchEvent(new Event(event));
  expect(owner.recordActivity).toHaveBeenCalledTimes(5);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  document.dispatchEvent(new Event('pointermove'));
  expect(owner.recordActivity).toHaveBeenCalledTimes(5);
  expect(owner.setForeground).toHaveBeenLastCalledWith(false);
  expect(owner.suspend).not.toHaveBeenCalled();
  window.dispatchEvent(new Event('offline'));
  expect(owner.suspend).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event('online'));
  expect(owner.resume).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event('pagehide'));
  window.dispatchEvent(new Event('pageshow'));
  expect(owner.suspend).toHaveBeenCalledTimes(2);
  expect(owner.resume).toHaveBeenCalledTimes(2);
  cleanup();
  document.dispatchEvent(new Event('input'));
  window.dispatchEvent(new Event('offline'));
  expect(owner.recordActivity).toHaveBeenCalledTimes(5);
  expect(owner.suspend).toHaveBeenCalledTimes(2);
});
