import { loadWebConfig, loadWebPushConfig } from './config';

describe('loadWebPushConfig', () => {
  const complete = {
    VITE_FIREBASE_API_KEY: ' public-api-key ',
    VITE_FIREBASE_PROJECT_ID: 'discordia-test',
    VITE_FIREBASE_MESSAGING_SENDER_ID: '1234567890',
    VITE_FIREBASE_APP_ID: '1:1234567890:web:abc',
    VITE_FIREBASE_VAPID_KEY: 'public-vapid-key',
  };

  it('returns the public Firebase Web configuration when complete', () => {
    expect(loadWebPushConfig(complete)).toEqual({
      firebase: {
        apiKey: 'public-api-key',
        projectId: 'discordia-test',
        messagingSenderId: '1234567890',
        appId: '1:1234567890:web:abc',
      },
      vapidKey: 'public-vapid-key',
    });
  });

  it('hides push when any value is absent or blank', () => {
    expect(loadWebPushConfig({})).toBeUndefined();
    expect(
      loadWebPushConfig({ ...complete, VITE_FIREBASE_VAPID_KEY: ' ' }),
    ).toBeUndefined();
  });
});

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
