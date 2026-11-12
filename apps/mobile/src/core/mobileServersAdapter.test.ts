import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { compileFunction } from 'node:vm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('./config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.example.test' }),
}));
vi.mock('expo-file-system', () => ({
  File: class {
    readonly name: string;
    readonly type: string;
    constructor(readonly uri: string) {
      this.name = uri.split('/').at(-1)!;
      this.type = uri.endsWith('.jpg')
        ? 'image/jpeg'
        : 'image/' + this.name.split('.').at(-1);
    }
    async bytes() {
      return new TextEncoder().encode('native-icon-bytes');
    }
  },
}));

const mobileRequire = createRequire(import.meta.url);
const expoRoot = dirname(mobileRequire.resolve('expo/package.json'));
type Multipart = { body: Uint8Array; boundary: string };
let convertFormData: (form: FormData) => Promise<Multipart>;
let installFormDataPatch: (form: typeof FormData) => void;

/** Exercise the installed Expo serializer rather than mocking fetch as successful.
 *
 * Only filesystem I/O is replaced. Loading Expo's real FormData patch and converter
 * reproduces the release failure for RN URI parts without loading native modules.
 */
function loadExpoModule(filename: string): Record<string, unknown> {
  const babel = mobileRequire('@babel/core') as {
    transformFileSync(path: string, options: Record<string, unknown>): { code?: string };
  };
  const transformed = babel.transformFileSync(filename, {
    babelrc: false,
    configFile: false,
    presets: [mobileRequire.resolve('@babel/preset-typescript')],
    plugins: [mobileRequire.resolve('@babel/plugin-transform-modules-commonjs')],
  });
  if (!transformed.code) throw new Error('Expo serializer transform failed');
  const module = { exports: {} as Record<string, unknown> };
  const load = (name: string) =>
    name.startsWith('.')
      ? loadExpoModule(resolve(dirname(filename), name + '.ts'))
      : mobileRequire(name);
  compileFunction(transformed.code, ['require', 'module', 'exports'], { filename })(
    load,
    module,
    module.exports,
  );
  return module.exports;
}

beforeAll(() => {
  convertFormData = loadExpoModule(
    resolve(expoRoot, 'src/winter/fetch/convertFormData.ts'),
  ).convertFormDataAsync as typeof convertFormData;
  installFormDataPatch = loadExpoModule(resolve(expoRoot, 'src/winter/FormData.ts'))
    .installFormDataPatch as typeof installFormDataPatch;
});
afterEach(async () => {
  const { clearActiveSession } = await import('@discordia/shared');
  clearActiveSession();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function activateSession() {
  const { setActiveSession } = await import('@discordia/shared');
  setActiveSession({
    accessToken: 'test-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    sessionExpiresAt: '2099-02-01T00:00:00Z',
    identity: {
      userId: '33333333-3333-4333-8333-333333333333',
      sessionId: 'session-1',
      isStaff: false,
    },
  });
}
function nativeFormData() {
  class NativeFormData {
    _parts: [string, unknown][] = [];
  }
  installFormDataPatch(NativeFormData as unknown as typeof FormData);
  vi.stubGlobal('FormData', NativeFormData);
}
function createdResponse() {
  return new Response(
    JSON.stringify({
      server: {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Community',
        icon_url: 'https://images.example.test/icon.png',
        owner_membership_id: '22222222-2222-4222-8222-222222222222',
      },
      channels: [],
    }),
    { status: 201 },
  );
}

describe('Expo-native server multipart composition (DIS-265)', () => {
  it('serializes settings icon/banner replacements with the installed Expo converter', async () => {
    nativeFormData();
    const { createMobileSettingsMultipart } = await import('./mobileServersAdapter');
    const upload = {
      kind: 'native' as const,
      uri: 'file:///banner.png',
      fileName: 'banner.png',
      mimeType: 'image/png',
      size: 16,
    };
    const form = createMobileSettingsMultipart({
      settingsVersion: '9007199254740993',
      name: 'Group',
      icon: { action: 'remove' },
      banner: { action: 'replace', upload },
    });
    const multipart = await convertFormData(form);
    const body = new TextDecoder().decode(multipart.body);
    expect(body).toContain('name="settings_version"\r\n\r\n9007199254740993');
    expect(body).toContain('name="icon_action"\r\n\r\nremove');
    expect(body).toContain('name="banner_action"\r\n\r\nreplace');
    expect(body).toContain('name="banner"; filename="banner.png"');
    expect(body).toContain('native-icon-bytes');
    expect(body).not.toContain('file:///');
  });
  it('serializes a custom emoji as exactly name and image parts', async () => {
    nativeFormData();
    const { createMobileCustomEmojiMultipart } = await import('./mobileServersAdapter');
    const form = createMobileCustomEmojiMultipart('party_cat', {
      kind: 'native',
      uri: 'file:///party.gif',
      fileName: 'party.gif',
      mimeType: 'image/gif',
      size: 16,
    });
    expect([...form.keys()]).toEqual(['name', 'image']);
    const body = new TextDecoder().decode((await convertFormData(form)).body);
    expect(body).toContain('name="name"\r\n\r\nparty_cat');
    expect(body).toContain('name="image"; filename="party.gif"');
    expect(body).toContain('content-type: image/gif');
    expect(body).not.toContain('file:///');
  });
  it('exposes the installed serializer rejection of the previous URI-object transport', async () => {
    nativeFormData();
    const form = new FormData();
    form.append('icon', {
      uri: 'file:///icon.png',
      type: 'image/png',
    } as unknown as Blob);
    await expect(convertFormData(form)).rejects.toThrow('Unsupported FormDataPart');
  });
  it.each([
    ['png', 'image/png'],
    ['jpg', 'image/jpeg'],
    ['webp', 'image/webp'],
  ])(
    'serializes actual %s file bytes with the installed Expo converter',
    async (extension, mimeType) => {
      nativeFormData();
      let multipart: Multipart | undefined;
      const fetch = vi.fn(async (_url: string, options: RequestInit) => {
        multipart = await convertFormData(options.body as FormData);
        return createdResponse();
      });
      vi.stubGlobal('fetch', fetch);
      await activateSession();
      const { mobileServersAdapter } = await import('./mobileServersAdapter');
      const detail = await mobileServersAdapter.create({
        name: 'Community',
        requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        icon: {
          kind: 'native',
          uri: 'file:///icon.' + extension,
          fileName: 'icon.' + extension,
          mimeType,
          size: 16,
        },
      });
      const [url, options] = fetch.mock.calls[0];
      expect(url).toBe('https://gateway.example.test/api/v1/servers');
      expect(new Headers(options.headers).get('Authorization')).toBe('Bearer test-token');
      expect(new Headers(options.headers).has('Content-Type')).toBe(false);
      expect(detail.iconUrl).toBe('https://images.example.test/icon.png');
      const body = new TextDecoder().decode(multipart!.body);
      expect(body).toContain('--' + multipart!.boundary);
      expect(body).toContain('name="name"\r\n\r\nCommunity');
      expect(body).toContain(
        'name="request_id"\r\n\r\naaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      );
      expect(body).toContain('name="icon"; filename="icon.' + extension + '"');
      expect(body).toContain('content-type: ' + mimeType + '\r\n');
      expect(body).toContain('native-icon-bytes');
    },
  );
  it('keeps iconless creation as authenticated JSON', async () => {
    const fetch = vi.fn().mockResolvedValue(createdResponse());
    vi.stubGlobal('fetch', fetch);
    await activateSession();
    const { mobileServersAdapter } = await import('./mobileServersAdapter');
    await mobileServersAdapter.create({
      name: 'Community',
      requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    const [, options] = fetch.mock.calls[0];
    expect(new Headers(options.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(options.body)).toEqual({
      name: 'Community',
      icon_url: null,
      request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
  });
});
