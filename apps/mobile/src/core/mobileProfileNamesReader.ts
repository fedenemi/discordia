import {
  createGatewayProfileNamesReader,
  type ProfileNamesReader,
} from '@discordia/shared';
import { loadMobileConfig } from './config';

let reader: ProfileNamesReader | undefined;

/** Lazily create the stable Users reader when the member-role panel is opened. */
export function getMobileProfileNamesReader(): ProfileNamesReader {
  reader ??= createGatewayProfileNamesReader(loadMobileConfig().apiBaseUrl);
  return reader;
}
