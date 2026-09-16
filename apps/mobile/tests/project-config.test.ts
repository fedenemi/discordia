/// <reference types="node" />

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

describe('project configuration', () => {
  it('keeps the public app identity and Expo Router entry point', () => {
    const appConfig = JSON.parse(readFileSync(resolve('app.json'), 'utf8'));
    const packageConfig = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));

    expect(appConfig.expo.name).toBe('Discordia');
    expect(appConfig.expo.slug).toBe('discordia-mobile');
    expect(packageConfig.main).toBe('expo-router/entry');
  });
});
