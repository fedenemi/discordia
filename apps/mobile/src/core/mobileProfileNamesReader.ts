import {
  createGatewayProfileNamesReader,
  type ProfileNamesReader,
  type ProfileSummariesReader,
} from '@discordia/shared';
import { loadMobileConfig } from './config';

let reader: ProfileNamesReader | undefined;

/** Lazily create the stable Users reader when the member-role panel is opened. */
export function getMobileProfileNamesReader(): ProfileNamesReader {
  reader ??= createGatewayProfileNamesReader(loadMobileConfig().apiBaseUrl);
  return reader;
}

export function getMobileProfileSummariesReader(): ProfileSummariesReader | undefined {
  return getMobileProfileNamesReader().readSummaries;
}
