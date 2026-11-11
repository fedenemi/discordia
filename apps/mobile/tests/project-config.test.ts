/// <reference types="node" />

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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

  it('pins the installed Android identity and registers notifications', () => {
    const appConfig = JSON.parse(readFileSync(resolve('app.json'), 'utf8'));

    // The package Expo already generated for installed builds; FCM is registered for it.
    expect(appConfig.expo.android.package).toBe('com.anonymous.discordiamobile');
    expect(appConfig.expo.plugins).toContainEqual([
      'expo-notifications',
      expect.objectContaining({ icon: expect.any(String) }),
    ]);
  });

  it('adds Firebase Android configuration only from GOOGLE_SERVICES_JSON', () => {
    const require = createRequire(import.meta.url);
    const dynamicConfig = require('../app.config.js') as (input: {
      config: Record<string, unknown>;
    }) => { android: Record<string, unknown>; extra: Record<string, unknown> };
    const base = {
      name: 'Discordia',
      android: { package: 'com.anonymous.discordiamobile' },
    };
    const previous = process.env.GOOGLE_SERVICES_JSON;
    try {
      delete process.env.GOOGLE_SERVICES_JSON;
      const withoutFirebase = dynamicConfig({ config: base });
      expect(withoutFirebase.android).toEqual(base.android);
      expect(withoutFirebase.extra.pushNotifications).toBe(false);

      process.env.GOOGLE_SERVICES_JSON = '/secure/google-services.json';
      const withFirebase = dynamicConfig({ config: base });
      expect(withFirebase.android).toEqual({
        package: 'com.anonymous.discordiamobile',
        googleServicesFile: '/secure/google-services.json',
      });
      expect(withFirebase.extra.pushNotifications).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.GOOGLE_SERVICES_JSON;
      else process.env.GOOGLE_SERVICES_JSON = previous;
    }
  });

  it('compiles the Android picker backports instead of consuming unpatched AARs', () => {
    const packageConfig = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));

    expect(packageConfig.expo.autolinking.android.buildFromSource).toEqual(
      expect.arrayContaining(['expo-modules-core', 'expo-image-picker']),
    );
  });
});
