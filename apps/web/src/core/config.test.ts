import { loadWebConfig } from './config';

describe('loadWebConfig', () => {
  it('normalizes the gateway URL', () => {
    const config = loadWebConfig({
      VITE_API_BASE_URL: 'https://gateway.example.test/',
    });

    expect(config.apiBaseUrl).toBe('https://gateway.example.test');
  });

  it('rejects missing configuration', () => {
    expect(() => loadWebConfig({})).toThrow('VITE_API_BASE_URL is required');
  });

  it('rejects non-HTTP URLs', () => {
    expect(() =>
      loadWebConfig({ VITE_API_BASE_URL: 'file:///tmp/gateway' }),
    ).toThrow('VITE_API_BASE_URL must use HTTP or HTTPS');
  });
});
