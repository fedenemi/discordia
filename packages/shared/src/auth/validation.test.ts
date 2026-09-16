import { describe, expect, it } from 'vitest';
import {
  validateEmail,
  validateUsername,
  validateRequiredPassword,
  validateSecurePassword,
  validatePasswordConfirmation,
} from './validation';

describe('authentication validation', () => {
  it.each(['', ' ', 'invalid', 'a@b', 'a b@example.test'])(
    'rejects email %j',
    (value) => expect(validateEmail(value)).toBeTruthy(),
  );
  it('accepts trimmed email and nonempty username', () => {
    expect(validateEmail(' user@example.test ')).toBeUndefined();
    expect(validateUsername(' User ')).toBeUndefined();
    expect(validateUsername(' ')).toBeTruthy();
    expect(validateRequiredPassword('')).toBeTruthy();
    expect(validateRequiredPassword('anything')).toBeUndefined();
  });
  it.each(['', 'short', 'password1', 'PASSWORD1', 'Password', 'Pass1'])(
    'rejects insecure password %j',
    (value) => expect(validateSecurePassword(value)).toBeTruthy(),
  );
  it('validates secure passwords and confirmation', () => {
    expect(validateSecurePassword('Password1')).toBeUndefined();
    expect(validatePasswordConfirmation('Password1', '')).toBeTruthy();
    expect(validatePasswordConfirmation('Password1', 'different')).toBeTruthy();
    expect(
      validatePasswordConfirmation('Password1', 'Password1'),
    ).toBeUndefined();
  });
});
