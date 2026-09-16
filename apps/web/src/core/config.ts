import { normalizeApiBaseUrl } from '@discordia/shared';
export type WebConfig = Readonly<{ apiBaseUrl: string }>;
export function loadWebConfig(
  environment: Record<string, string | boolean | undefined> = import.meta.env,
): WebConfig {
  return {
    apiBaseUrl: normalizeApiBaseUrl(
      environment.VITE_API_BASE_URL,
      'VITE_API_BASE_URL',
    ),
  };
}
