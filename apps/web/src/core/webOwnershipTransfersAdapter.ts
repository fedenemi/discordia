import { createGatewayOwnershipTransfersAdapter } from '@discordia/shared';

/** Web owns only the public Gateway origin; Shared reads the current in-memory
 * session for every request so a renewed token is never captured at startup.
 */
export function createWebOwnershipTransfersAdapter(apiBaseUrl: string) {
  return createGatewayOwnershipTransfersAdapter({ apiBaseUrl });
}
