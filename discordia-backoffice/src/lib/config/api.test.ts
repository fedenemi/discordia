import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllEnvs());
describe('public Gateway configuration', () => {
  it.each([
    'https://user:secret@gateway.example/api',
    '//gateway.example/api',
    'javascript:alert(1)',
    '/api?token=secret',
    '/api#fragment',
    'relative/api',
  ])('rejects invalid or credential-bearing bases: %s', async base => {
    vi.resetModules();
    vi.stubEnv('VITE_API_BASE_URL', base);
    await expect(import('./api')).rejects.toThrow('VITE_API_BASE_URL');
  });
  it.each(['/api', 'https://gateway.example/api/'])(
    'accepts a Gateway prefix: %s',
    async base => {
      vi.resetModules();
      vi.stubEnv('VITE_API_BASE_URL', base);
      const { apiBaseUrl } = await import('./api');
      expect(apiBaseUrl.endsWith('/api')).toBe(true);
    },
  );
});
