import { defineConfig } from 'vitest/config';

// Mobile unit tests cover platform-neutral logic (geometry, formatting, state).
// They run in Node, so they must not import React Native runtime modules.
export default defineConfig({ test: { include: ['src/**/*.test.ts'] } });
