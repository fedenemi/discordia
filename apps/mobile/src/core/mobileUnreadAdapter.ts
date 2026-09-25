import { createGatewayUnreadAdapter } from '@discordia/shared';
import { loadMobileConfig } from './config';

const { apiBaseUrl } = loadMobileConfig();

export const mobileUnreadAdapter = createGatewayUnreadAdapter({ apiBaseUrl });
