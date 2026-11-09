import {
  createGatewayMentionOptionsReader,
  type MentionOptionsReader,
} from '@discordia/shared';
import { loadWebConfig } from './config';

let reader: MentionOptionsReader | undefined;

export function getWebMentionOptionsReader(): MentionOptionsReader {
  return (reader ??= createGatewayMentionOptionsReader(
    loadWebConfig().apiBaseUrl,
  ));
}
