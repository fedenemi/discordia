import {
  createGatewayMentionOptionsReader,
  type MentionOptionsReader,
} from '@discordia/shared';
import { loadMobileConfig } from './config';

let reader: MentionOptionsReader | undefined;

export function getMobileMentionOptionsReader(): MentionOptionsReader {
  return (reader ??= createGatewayMentionOptionsReader(loadMobileConfig().apiBaseUrl));
}
