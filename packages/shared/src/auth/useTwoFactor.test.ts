import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TwoFactorError, type TwoFactorAdapter } from './twoFactor';
import { useTwoFactorManagement } from './useTwoFactor';

afterEach(cleanup);

function adapter(overrides: Partial<TwoFactorAdapter> = {}): TwoFactorAdapter {
  return {
    read: vi.fn().mockResolvedValue({ enabled: false }),
    start: vi.fn().mockResolvedValue({
      provisioningUri:
        'otpauth://totp/Discordia%3Aperson%40example.test?secret=JBSWY3DPEHPK3PXP',
      manualKey: 'JBSWY3DPEHPK3PXP',
      expiresAt: '2026-10-22T21:10:00Z',
    }),
    confirm: vi.fn().mockResolvedValue({
      recoveryCodes: ['ABCD-EFGH'],
      confirmedAt: '2026-10-22T21:02:00Z',
    }),
    disable: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('shared two-factor management state', () => {
  it('starts, confirms, exposes recovery codes once, and disables', async () => {
    const service = adapter();
    const state = renderHook(() =>
      useTwoFactorManagement(service, 'user:session'),
    );
    await settle();
    expect(state.result.current.state).toEqual({
      status: 'ready',
      value: { enabled: false },
    });

    await act(() => state.result.current.start());
    expect(state.result.current.enrollment?.manualKey).toBe('JBSWY3DPEHPK3PXP');
    await act(() => state.result.current.confirm('123456'));
    expect(state.result.current.state).toEqual({
      status: 'ready',
      value: {
        enabled: true,
        confirmedAt: '2026-10-22T21:02:00Z',
      },
    });
    expect(state.result.current.recoveryCodes).toEqual(['ABCD-EFGH']);
    act(() => state.result.current.acknowledgeRecoveryCodes());
    expect(state.result.current.recoveryCodes).toBeUndefined();

    await act(() => state.result.current.disable('current-password'));
    expect(state.result.current.state).toEqual({
      status: 'ready',
      value: { enabled: false },
    });
  });

  it('blocks duplicate setup requests', async () => {
    let finish!: (
      value: Awaited<ReturnType<TwoFactorAdapter['start']>>,
    ) => void;
    const service = adapter({
      start: vi.fn(
        () =>
          new Promise<Awaited<ReturnType<TwoFactorAdapter['start']>>>(
            (resolve) => {
              finish = resolve;
            },
          ),
      ),
    });
    const state = renderHook(() =>
      useTwoFactorManagement(service, 'user:session'),
    );
    await settle();
    let pending!: Promise<void>;
    act(() => {
      pending = state.result.current.start();
      void state.result.current.start();
    });
    expect(service.start).toHaveBeenCalledOnce();
    await act(async () => {
      finish({
        provisioningUri:
          'otpauth://totp/Discordia%3Aperson?secret=JBSWY3DPEHPK3PXP',
        manualKey: 'JBSWY3DPEHPK3PXP',
        expiresAt: '2026-10-22T21:10:00Z',
      });
      await pending;
    });
  });

  it('does not claim disabled after an uncertain request', async () => {
    const service = adapter({
      read: vi.fn().mockResolvedValue({ enabled: true }),
      disable: vi
        .fn()
        .mockRejectedValue(
          new TwoFactorError('request_uncertain', 'Resultado incierto'),
        ),
    });
    const state = renderHook(() =>
      useTwoFactorManagement(service, 'user:session'),
    );
    await settle();
    await act(() => state.result.current.disable('current-password'));
    expect(state.result.current.state).toEqual({
      status: 'ready',
      value: { enabled: true },
    });
    expect(state.result.current.actionError).toBe('Resultado incierto');
  });

  it('drops pending secrets when the logical session changes', async () => {
    const service = adapter();
    const state = renderHook(
      ({ sessionKey }) => useTwoFactorManagement(service, sessionKey),
      { initialProps: { sessionKey: 'user-a:session-a' } },
    );
    await settle();
    await act(() => state.result.current.start());
    expect(state.result.current.enrollment).toBeDefined();

    state.rerender({ sessionKey: 'user-b:session-b' });
    await settle();
    expect(state.result.current.enrollment).toBeUndefined();
    expect(service.read).toHaveBeenCalledTimes(2);
  });
});
