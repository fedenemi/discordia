import { describe, expect, it } from 'vitest';
import { normalizeApiBaseUrl } from './config';

describe('public API URL configuration', () => {
  it('normalizes URLs for either platform', () =>
    expect(normalizeApiBaseUrl('https://example.test/', 'API_URL')).toBe(
      'https://example.test',
    ));
  it.each([undefined, '', false])(
    'rejects missing or invalid values',
    (value) =>
      expect(() => normalizeApiBaseUrl(value, 'API_URL')).toThrow(
        'API_URL is required',
      ),
  );
  it('rejects unsupported protocols', () =>
    expect(() => normalizeApiBaseUrl('file:///tmp/api', 'API_URL')).toThrow(
      'API_URL must use HTTP or HTTPS',
    ));
});
