import { AppState, type AppStateStatus } from 'react-native';
import { expect, it, vi } from 'vitest';
import type { DirectSession } from '@discordia/shared';
import { bindMobileDirectLifecycle } from './DirectSession';
vi.mock('expo-router', () => ({ router: { replace: vi.fn() } }));
vi.mock('../servers/ServerControls', () => ({ ServerButton: 'ServerButton' }));
it('suspends in the background and resumes only in the foreground without route ownership', () => {
  let changed!: (state: AppStateStatus) => void;
  const remove = vi.fn();
  vi.mocked(AppState.addEventListener).mockImplementation((_event, callback) => {
    changed = callback;
    return { remove };
  });
  const owner = { suspend: vi.fn(), resume: vi.fn() };
  const cleanup = bindMobileDirectLifecycle(owner as unknown as DirectSession);
  changed('background');
  changed('inactive');
  changed('active');
  expect(owner.suspend).toHaveBeenCalledTimes(2);
  expect(owner.resume).toHaveBeenCalledOnce();
  cleanup();
  expect(remove).toHaveBeenCalledOnce();
});
