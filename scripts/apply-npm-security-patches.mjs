import {
  applyNpmSecurityPatches,
  verifyNpmSecurityPatches,
} from './npm-security-patches.mjs';

applyNpmSecurityPatches();
verifyNpmSecurityPatches();
console.log('Local npm security backports passed their regression checks.');
