import {
  createGatewayModerationAdapter,
  type ModerationAdapter,
} from '@discordia/shared';
import { loadMobileConfig } from './config';

let adapter: ModerationAdapter | undefined;

/** Read platform configuration when moderation is first opened. Reuse the same
 * transport thereafter so panel close and login renewal preserve command scope.
 */
export function getMobileModerationAdapter() {
  return (adapter ??= createGatewayModerationAdapter({
    apiBaseUrl: loadMobileConfig().apiBaseUrl,
  }));
}
