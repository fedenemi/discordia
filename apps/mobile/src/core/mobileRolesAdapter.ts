import { createGatewayRolesAdapter } from '@discordia/shared';
import { loadMobileConfig } from './config';

/** Keep one native Gateway adapter identity across panel mounts. Shared owns
 * request cancellation and safe errors; reconstructing this object per render
 * would retire the role hook's scoped reads and selection state.
 */
const { apiBaseUrl } = loadMobileConfig();
export const mobileRolesAdapter = createGatewayRolesAdapter({ apiBaseUrl });
