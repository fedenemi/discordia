import { describe, expect, it } from 'vitest';

import {
  isValidDeviceCredential,
  validatePin,
  validatePinConfirmation,
} from './pin';

describe('PIN validation', () => {
  it.each([
    ['', 'Ingresá tu PIN.'],
    ['12a456', 'El PIN debe contener solo números.'],
    ['12345', 'Usá entre 6 y 64 dígitos.'],
    ['1'.repeat(65), 'Usá entre 6 y 64 dígitos.'],
  ])('rejects %j without sending it', (pin, message) => {
    expect(validatePin(pin)).toBe(message);
  });

  it('accepts the bounded ASCII digit contract', () => {
    expect(validatePin('012345')).toBeUndefined();
    expect(validatePin('9'.repeat(64))).toBeUndefined();
  });

  it('requires an exact confirmation', () => {
    expect(validatePinConfirmation('123456', '')).toBe('Confirmá tu PIN.');
    expect(validatePinConfirmation('123456', '654321')).toBe(
      'Los PIN no coinciden.',
    );
    expect(validatePinConfirmation('123456', '123456')).toBeUndefined();
  });

  it('recognizes only the canonical 43-character device credential', () => {
    expect(isValidDeviceCredential('A'.repeat(43))).toBe(true);
    expect(isValidDeviceCredential(`${'A'.repeat(42)}=`)).toBe(false);
    expect(isValidDeviceCredential('A'.repeat(44))).toBe(false);
  });
});
