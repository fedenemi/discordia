import {
  applyNpmSecurityPatches,
  verifyNpmSecurityPatches,
} from './npm-security-patches.mjs';

applyNpmSecurityPatches();
verifyNpmSecurityPatches();
console.log('Local security checks and Android picker backport checks passed.');
