import {
  createGatewayChannelRoleOverridesAdapter,
  createGatewayProfileNamesReader,
  createGatewayRolesAdapter,
} from '@discordia/shared';
import { loadMobileConfig } from './config';

/**
 * Construct once so panel collapse and token renewal keep the same Shared hook
 * scope. Shared owns scoped reads, cancellation, and safe errors; the adapter
 * reads the current in-memory token for each Gateway request.
 */
const { apiBaseUrl } = loadMobileConfig();
export const mobileRolesAdapter = createGatewayRolesAdapter({ apiBaseUrl });

/** Channel exceptions share the same Gateway and logical-login boundary. */
export const mobileChannelRoleOverridesAdapter = createGatewayChannelRoleOverridesAdapter(
  { apiBaseUrl },
);

/** Use the same public Gateway origin and current in-memory bearer for names. */
export const mobileRoleMemberNamesReader = createGatewayProfileNamesReader(apiBaseUrl);
