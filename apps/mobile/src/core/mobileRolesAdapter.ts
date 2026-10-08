import { createGatewayRolesAdapter } from '@discordia/shared';
import { loadMobileConfig } from './config';

const { apiBaseUrl } = loadMobileConfig();

/**
 * Construct once so panel collapse and token renewal keep the same Shared hook
 * scope; the adapter reads the current in-memory token for each Gateway request.
 */
export const mobileRolesAdapter = createGatewayRolesAdapter({ apiBaseUrl });
