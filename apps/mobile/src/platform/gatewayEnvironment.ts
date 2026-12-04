import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

export type GatewayEnvironment = 'render' | 'local';

const preferenceKey = 'discordia.gatewayEnvironment';

function origin(value: string, environment: GatewayEnvironment): string {
  const url = new URL(value);
  const validTransport =
    environment === 'render'
      ? url.protocol === 'https:'
      : url.protocol === 'http:' && url.hostname === 'localhost';
  if (!validTransport || url.href !== `${url.origin}/`) {
    throw new Error(`Invalid Android ${environment} Gateway origin`);
  }
  return url.origin;
}

export function androidGatewayOrigins(render?: string, local?: string) {
  return {
    render: origin(render || 'https://discordia-gateway.onrender.com', 'render'),
    local: origin(local || 'http://localhost:18006', 'local'),
  };
}

function readSelection(): GatewayEnvironment {
  try {
    return SecureStore.getItem(preferenceKey) === 'local' ? 'local' : 'render';
  } catch {
    // An unreadable setting must never redirect the app to a local server.
    return 'render';
  }
}

export const canSelectGateway = Platform.OS === 'android';
export const selectedGateway = canSelectGateway ? readSelection() : 'render';

/**
 * Resolve the origin once, before any session adapter or socket is created.
 * Reloading JS on a switch rebuilds every owner from the same persisted choice.
 */
export function startupGatewayOrigin(): string {
  if (!canSelectGateway) {
    return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  }
  return androidGatewayOrigins(
    process.env.EXPO_PUBLIC_API_RENDER_URL,
    process.env.EXPO_PUBLIC_API_LOCAL_URL,
  )[selectedGateway];
}

/** Old unqualified credentials cannot be assigned to either Gateway safely. */
export function gatewayStorageKey(key: string, gatewayOrigin = startupGatewayOrigin()) {
  if (!canSelectGateway) return key;
  const suffix = Array.from(gatewayOrigin, character =>
    character.charCodeAt(0).toString(16).padStart(2, '0'),
  ).join('');
  return `${key}.${suffix}`;
}

/** Probe only the local Gateway, without credentials or a fallback to Render. */
export async function localGatewayAvailable(signal: AbortSignal): Promise<boolean> {
  if (selectedGateway !== 'local') return false;
  try {
    const result = await fetch(`${startupGatewayOrigin()}/readyz`, { signal });
    return result.status < 500;
  } catch {
    return false;
  }
}

/** A failed reload leaves the current transport intact and restores its preference. */
export async function selectGateway(
  environment: GatewayEnvironment,
  reload = async () => (await import('expo')).reloadAppAsync(),
) {
  if (!canSelectGateway || environment === selectedGateway) return;
  await SecureStore.setItemAsync(preferenceKey, environment);
  try {
    await reload();
  } catch (error) {
    await SecureStore.setItemAsync(preferenceKey, selectedGateway);
    throw error;
  }
}
