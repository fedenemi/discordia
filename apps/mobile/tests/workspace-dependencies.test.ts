import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const mobileRequire = createRequire(resolve('package.json'));
const webRequire = createRequire(resolve('../web/package.json'));
const sharedRequire = createRequire(resolve('../../packages/shared/package.json'));

describe('workspace runtime compatibility', () => {
  it('loads one React instance for both interfaces, shared hooks and renderers', () => {
    const expected = mobileRequire.resolve('react');
    const nativeRequire = createRequire(
      mobileRequire.resolve('react-native/package.json'),
    );
    const domRequire = createRequire(webRequire.resolve('react-dom/package.json'));
    expect(webRequire.resolve('react')).toBe(expected);
    expect(sharedRequire.resolve('react')).toBe(expected);
    expect(nativeRequire.resolve('react')).toBe(expected);
    expect(domRequire.resolve('react')).toBe(expected);
  });

  it('resolves Expo Router from its route generator in the monorepo', () => {
    const routerServerRequire = createRequire(
      mobileRequire.resolve('@expo/router-server/package.json'),
    );
    expect(routerServerRequire.resolve('expo-router/_ctx-shared')).toBe(
      mobileRequire.resolve('expo-router/_ctx-shared'),
    );
  });

  it('shares native animation dependencies with Expo and its router', () => {
    const routerRequire = createRequire(
      mobileRequire.resolve('expo-router/package.json'),
    );
    for (const name of [
      'react-native-worklets',
      'react-native-reanimated',
      'react-native-gesture-handler',
    ]) {
      expect(routerRequire.resolve(name)).toBe(mobileRequire.resolve(name));
    }
  });
});
