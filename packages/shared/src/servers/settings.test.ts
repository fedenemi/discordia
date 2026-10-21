import { describe, expect, it } from 'vitest';
import {
  isSettingsVersion,
  normalizeSettingsName,
  parseSettings,
  settingsProjection,
  validateServerBannerDimensions,
  validateSettingsInput,
  validateSettingsName,
} from './settings';

describe('settings contract validation', () => {
  it.each(['1', '9007199254740993', '9223372036854775807'])(
    'preserves exact revision %s',
    (version) => expect(isSettingsVersion(version)).toBe(true),
  );
  it.each([
    1,
    9007199254740992,
    '0',
    '01',
    '+1',
    '-1',
    ' 1',
    '1 ',
    '1.0',
    '9223372036854775808',
    null,
  ])('rejects invalid revision %s', (version) =>
    expect(isSettingsVersion(version)).toBe(false),
  );
  it.each([
    '  Study Group  ',
    '\tStudy Group\n',
    '\u001cGroup\u0085',
    '😀'.repeat(100),
  ])('accepts Python-normalized names %s', (value) =>
    expect(validateSettingsName(value)).toBeUndefined(),
  );
  it.each([
    '',
    ' ',
    'a'.repeat(101),
    ' '.repeat(100) + 'a',
    'Study\nGroup',
    'a\0',
    '\0a ',
    '\ufeffGroup',
    'a\u00a0b',
    'a\u200bb',
  ])('rejects invalid name %s', (value) =>
    expect(validateSettingsName(value)).toBeTruthy(),
  );
  it('strips Python whitespace but preserves printable case and internal spaces', () =>
    expect(normalizeSettingsName('\u001c  Study  Group\n')).toBe(
      'Study  Group',
    ));
  it.each([
    [960, 320],
    [960, 480],
    [1280, 320],
    [1200, 400],
  ])('accepts banner dimensions %s/%s', (w, h) =>
    expect(validateServerBannerDimensions(w, h)).toBeUndefined(),
  );
  it.each([
    [959, 320],
    [1280, 319],
    [1200, 1200],
    [1601, 400],
    [10000, 3000],
    [NaN, 320],
    [960.5, 320],
  ])('rejects banner dimensions %s/%s', (w, h) =>
    expect(validateServerBannerDimensions(w, h)).toBeTruthy(),
  );
  it.each([
    undefined,
    { action: 'keep' },
    { action: 'remove' },
    {
      action: 'replace',
      upload: {
        kind: 'native',
        uri: 'file:///banner.png',
        fileName: 'banner.png',
        mimeType: 'image/png',
        size: 100,
      },
    },
  ])('validates image operations %s', (banner) =>
    expect(validateSettingsInput({ settingsVersion: '7', banner })).toBe(true),
  );
  it.each([
    null,
    { action: 'replace' },
    { action: 'remove', upload: {} },
    { action: 'keep', upload: {} },
    { action: 'REPLACE', upload: {} },
    {
      action: 'replace',
      upload: {
        kind: 'native',
        uri: '',
        fileName: 'a',
        mimeType: 'image/png',
        size: 1,
      },
    },
    {
      action: 'replace',
      upload: {
        kind: 'native',
        uri: 'file:///a',
        fileName: 'a',
        mimeType: 'image/svg+xml',
        size: 1,
      },
    },
    {
      action: 'replace',
      upload: {
        kind: 'native',
        uri: 'file:///a',
        fileName: 'a',
        mimeType: 'image/png',
        size: 5242881,
      },
    },
  ])('rejects malformed operations %s', (icon) =>
    expect(validateSettingsInput({ settingsVersion: '7', icon })).toBe(false),
  );
  it('rejects unknown input fields and explicit null names', () => {
    expect(
      validateSettingsInput({
        settingsVersion: '7',
        icon_url: 'https://example.test/a',
      }),
    ).toBe(false);
    expect(validateSettingsInput({ settingsVersion: '7', name: null })).toBe(
      false,
    );
  });
  it('never fabricates revisions for old projections', () => {
    expect(settingsProjection({})).toEqual({});
    expect(() => settingsProjection({ settings_version: 7 })).toThrow();
    expect(() => settingsProjection({ banner_url: 4 })).toThrow();
  });
  it('requires the complete five-field result with matching identity', () => {
    const body = {
      server_id: 'a',
      name: 'Name',
      icon_url: null,
      banner_url: null,
      settings_version: '7',
    };
    expect(parseSettings(body, 'a')).toEqual({
      serverId: 'a',
      name: 'Name',
      settingsVersion: '7',
    });
    expect(() =>
      parseSettings({ ...body, banner_url: undefined }, 'a'),
    ).toThrow();
    expect(() => parseSettings(body, 'b')).toThrow();
    expect(() => parseSettings({ ...body, extra: true }, 'a')).toThrow();
  });
});
