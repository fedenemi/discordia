import {
  applyNpmSecurityPatches,
  verifyNpmSecurityPatches,
} from './npm-security-patches.mjs';

applyNpmSecurityPatches();
await verifyNpmSecurityPatches();
console.log(
  'Dependency security, Zod compatibility, and Android picker checks passed.',
);
