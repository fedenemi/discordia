import { createMobileProfileUpdater } from './createMobileProfileUpdater';
import { loadMobileConfig } from './config';

const { apiBaseUrl } = loadMobileConfig();

export const mobileProfileUpdater = createMobileProfileUpdater(apiBaseUrl);
