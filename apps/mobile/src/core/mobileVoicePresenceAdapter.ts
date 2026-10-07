import { randomUUID } from 'expo-crypto';
import { createGatewayVoicePresenceAdapter } from '@discordia/shared';
import { openNativeSocket } from './mobileChannelMessagesAdapter';
import { loadMobileConfig } from './config';

export const mobileVoicePresenceAdapter = createGatewayVoicePresenceAdapter(
  loadMobileConfig().apiBaseUrl,
  openNativeSocket,
  randomUUID,
);
