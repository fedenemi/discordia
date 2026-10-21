import { createGatewayMessageSearchReader } from '@discordia/shared';
import { loadMobileConfig } from './config';

export const mobileMessageSearchReader = createGatewayMessageSearchReader(
  loadMobileConfig().apiBaseUrl,
);
