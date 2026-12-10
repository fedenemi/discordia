import { describe, expect, it } from 'vitest';
import { normalizeBanReason, validateBanReason } from './moderation';

describe('Servers reason normalization', () => {
  it('removes Python whitespace and keeps inner whitespace', () => {
    expect(normalizeBanReason('\u0085\u001C reason\ninside \u001F')).toBe(
      'reason\ninside',
    );
  });
  it('turns Unicode whitespace-only input into null', () => {
    expect(normalizeBanReason('\u0085\u001C\u00A0\u3000')).toBeNull();
  });
  it('preserves a byte-order mark as Servers does', () => {
    expect(normalizeBanReason(' \uFEFFreason\uFEFF ')).toBe(
      '\uFEFFreason\uFEFF',
    );
  });
  it('checks the raw code-point limit before whitespace normalization', () => {
    expect(validateBanReason('\u0085'.repeat(501))).toBeDefined();
    expect(validateBanReason('😀'.repeat(500))).toBeUndefined();
    expect(validateBanReason('reason\0')).toBeDefined();
  });
});
