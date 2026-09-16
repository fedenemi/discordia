import { normalizeApiBaseUrl } from '@discordia/shared';
export type MobileConfig = Readonly<{ apiBaseUrl: string }>;
export function loadMobileConfig(
  value = process.env.EXPO_PUBLIC_API_BASE_URL,
): MobileConfig {
  return { apiBaseUrl: normalizeApiBaseUrl(value, 'EXPO_PUBLIC_API_BASE_URL') };
}
