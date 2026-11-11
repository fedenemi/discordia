import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { deferred, session } from './unreadLive.test-support';
import {
  PushNotificationsError,
  type PushNotificationsAdapter,
  type PushSettings,
} from './pushNotifications';
import { usePushSettings } from './usePushSettings';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

function adapterWith(
  overrides: Partial<PushNotificationsAdapter> = {},
): PushNotificationsAdapter {
  return {
    readSettings: vi.fn().mockResolvedValue({ pushEnabled: true }),
    writeSettings: vi.fn().mockImplementation(async (enabled: boolean) => ({
      pushEnabled: enabled,
    })),
    registerDevice: vi.fn(),
    deleteDevice: vi.fn(),
    ...overrides,
  };
}

it('is hidden without platform push configuration or a session', () => {
  expect(
    renderHook(() => usePushSettings(undefined)).result.current.status,
  ).toBe('hidden');
  clearActiveSession();
  const adapter = adapterWith();
  expect(renderHook(() => usePushSettings(adapter)).result.current.status).toBe(
    'hidden',
  );
  expect(adapter.readSettings).not.toHaveBeenCalled();
});

it('hides the controls when Notifications reports push unavailable', async () => {
  const adapter = adapterWith({
    readSettings: vi
      .fn()
      .mockRejectedValue(new PushNotificationsError('unavailable')),
  });
  const hook = renderHook(() => usePushSettings(adapter));
  expect(hook.result.current.status).toBe('loading');
  await waitFor(() => expect(hook.result.current.status).toBe('hidden'));
});

it('reads, writes and confirms the account switch', async () => {
  const adapter = adapterWith();
  const hook = renderHook(() => usePushSettings(adapter));
  await waitFor(() => expect(hook.result.current.status).toBe('ready'));
  expect(hook.result.current.enabled).toBe(true);
  act(() => hook.result.current.setEnabled(false));
  expect(hook.result.current.pending).toBe(true);
  act(() => hook.result.current.setEnabled(true));
  await waitFor(() => expect(hook.result.current.pending).toBe(false));
  expect(adapter.writeSettings).toHaveBeenCalledOnce();
  expect(hook.result.current.enabled).toBe(false);
});

it('rereads after an uncertain write before showing the error', async () => {
  const adapter = adapterWith({
    readSettings: vi
      .fn()
      .mockResolvedValueOnce({ pushEnabled: true })
      .mockResolvedValueOnce({ pushEnabled: false }),
    writeSettings: vi
      .fn()
      .mockRejectedValue(new PushNotificationsError('request_failed')),
  });
  const hook = renderHook(() => usePushSettings(adapter));
  await waitFor(() => expect(hook.result.current.status).toBe('ready'));
  act(() => hook.result.current.setEnabled(false));
  await waitFor(() => expect(hook.result.current.pending).toBe(false));
  expect(hook.result.current.enabled).toBe(false);
  expect(hook.result.current.error).toMatch(/No pudimos guardar/);
});

it('keeps the confirmed value when the reconciliation read also fails', async () => {
  const adapter = adapterWith({
    readSettings: vi
      .fn()
      .mockResolvedValueOnce({ pushEnabled: true })
      .mockRejectedValueOnce(new Error('offline')),
    writeSettings: vi.fn().mockRejectedValue(new Error('offline')),
  });
  const hook = renderHook(() => usePushSettings(adapter));
  await waitFor(() => expect(hook.result.current.status).toBe('ready'));
  act(() => hook.result.current.setEnabled(false));
  await waitFor(() => expect(hook.result.current.pending).toBe(false));
  expect(hook.result.current.enabled).toBe(true);
  expect(hook.result.current.error).not.toBe('');
});

it('hides the switch when a write discovers push was disabled', async () => {
  const adapter = adapterWith({
    writeSettings: vi
      .fn()
      .mockRejectedValue(new PushNotificationsError('unavailable')),
  });
  const hook = renderHook(() => usePushSettings(adapter));
  await waitFor(() => expect(hook.result.current.status).toBe('ready'));
  act(() => hook.result.current.setEnabled(false));
  await waitFor(() => expect(hook.result.current.status).toBe('hidden'));
});

it('retries a failed read and retires work across login replacement', async () => {
  const pending = deferred<PushSettings>();
  let firstSignal!: AbortSignal;
  const adapter = adapterWith({
    readSettings: vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce((signal: AbortSignal) => {
        firstSignal = signal;
        return pending.promise;
      })
      .mockResolvedValue({ pushEnabled: false }),
  });
  const hook = renderHook(() => usePushSettings(adapter));
  await waitFor(() => expect(hook.result.current.status).toBe('error'));
  act(() => hook.result.current.retry());
  await waitFor(() => expect(adapter.readSettings).toHaveBeenCalledTimes(2));
  act(() =>
    setActiveSession({
      ...session,
      identity: {
        ...session.identity,
        sessionId: '13000000-0000-4000-8000-000000000002',
      },
    }),
  );
  expect(firstSignal.aborted).toBe(true);
  pending.resolve({ pushEnabled: true });
  await waitFor(() => expect(hook.result.current.status).toBe('ready'));
  expect(hook.result.current.enabled).toBe(false);
});
