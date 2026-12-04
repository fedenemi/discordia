import { describe, expect, it } from 'vitest';

import { parseRecoveryCredentials, recoveryAppLink } from './recoveryLink';

describe('password recovery links', () => {
  it('reads the complete proof from browser and native URLs', () => {
    expect(
      parseRecoveryCredentials(
        '/password-recovery#reset_id=reset-1&token=secret-token',
      ),
    ).toEqual({ resetId: 'reset-1', token: 'secret-token' });
    expect(
      parseRecoveryCredentials(
        'discordia://reset-password#token=secret-token&reset_id=reset-1',
      ),
    ).toEqual({ resetId: 'reset-1', token: 'secret-token' });
  });

  it('builds an app link that carries the same proof', () => {
    const credentials = { resetId: 'reset 1', token: 'secret&token=x' };
    const link = recoveryAppLink(credentials);
    expect(link.startsWith('discordia://reset-password#')).toBe(true);
    expect(parseRecoveryCredentials(link)).toEqual(credentials);
  });

  it.each([
    '/password-recovery',
    '/password-recovery#reset_id=reset-1',
    '/password-recovery#token=secret-token',
  ])('rejects incomplete proof in %s', (url) => {
    expect(parseRecoveryCredentials(url)).toBeUndefined();
  });
});
