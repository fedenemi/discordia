import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockAuthAdapter } from './mockAuthAdapter';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('existing simulated behavior', () => {
  it('normalizes the demo email', async () => {
    const request = mockAuthAdapter.login({
      email: ' ALEX.GAMER@gmail.com ',
      password: 'Discordia1',
    });
    await vi.runAllTimersAsync();
    await expect(request).resolves.toEqual({
      email: 'alex.gamer@gmail.com',
      displayName: 'AlexGamer',
    });
  });
  it.each([
    { email: 'unknown@example.test', password: 'Discordia1' },
    { email: 'alex.gamer@gmail.com', password: 'wrong' },
  ])('rejects invalid credentials', async (input) => {
    const assertion = expect(
      mockAuthAdapter.login(input),
    ).rejects.toMatchObject({ code: 'invalid_credentials' });
    await vi.runAllTimersAsync();
    await assertion;
  });
  it('rejects registration of the demo account', async () => {
    const assertion = expect(
      mockAuthAdapter.register({
        email: 'alex.gamer@gmail.com',
        username: 'Alex',
        password: 'Password1',
      }),
    ).rejects.toMatchObject({ code: 'email_in_use' });
    await vi.runAllTimersAsync();
    await assertion;
  });
  it('returns a simulated new user without persisting an account', async () => {
    const request = mockAuthAdapter.register({
      email: ' USER@example.test ',
      username: ' User ',
      password: 'Password1',
    });
    await vi.runAllTimersAsync();
    await expect(request).resolves.toEqual({
      email: 'user@example.test',
      displayName: 'User',
    });
    const assertion = expect(
      mockAuthAdapter.login({
        email: 'user@example.test',
        password: 'Password1',
      }),
    ).rejects.toMatchObject({ code: 'invalid_credentials' });
    await vi.runAllTimersAsync();
    await assertion;
  });
  it('simulates recovery and reset without changing credentials', async () => {
    const recovery =
      mockAuthAdapter.requestPasswordRecovery('user@example.test');
    const reset = mockAuthAdapter.resetPassword({
      resetId: 'reset-id',
      token: 'recovery-token',
      newPassword: 'NewPassword2',
      newPasswordConfirmation: 'NewPassword2',
    });
    await vi.runAllTimersAsync();
    await expect(recovery).resolves.toBeUndefined();
    await expect(reset).resolves.toBeUndefined();
    const login = mockAuthAdapter.login({
      email: 'alex.gamer@gmail.com',
      password: 'Discordia1',
    });
    await vi.runAllTimersAsync();
    await expect(login).resolves.toBeDefined();
  });
});
