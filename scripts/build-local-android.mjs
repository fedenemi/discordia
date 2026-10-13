/**
 * Build and inspect a standalone local APK inside the disposable Android image.
 * Only public build inputs enter the bundle. Generated native edits are confined
 * to this image: the testing APK uses HTTP and the generated debug signing key,
 * while the maintained Expo configuration and production policy stay unchanged.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function run(command, args, cwd, capture = false) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit',
    env: process.env,
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      `Local Android build failed in ${command}; no new APK published.`,
    );
  }
  return result.stdout;
}

const endpoint = new URL(process.env.EXPO_PUBLIC_API_BASE_URL ?? '');
if (
  endpoint.protocol !== 'http:' ||
  endpoint.username ||
  endpoint.password ||
  endpoint.search ||
  endpoint.hash ||
  endpoint.pathname !== '/' ||
  !/^\d+\.\d+\.\d+\.\d+$/.test(endpoint.hostname)
) {
  throw new Error(
    'A credential-free local HTTP IPv4 Gateway origin is required.',
  );
}
const mobile = resolve('apps/mobile');
run(
  'npx',
  ['--no-install', 'expo', 'prebuild', '--platform', 'android', '--no-install'],
  mobile,
);
const android = resolve(mobile, 'android');
const manifestPath = resolve(android, 'app/src/main/AndroidManifest.xml');
const manifest = readFileSync(manifestPath, 'utf8');
const cleartextManifest = manifest.replace(
  /android:usesCleartextTraffic="[^"]*"/g,
  '',
);
writeFileSync(
  manifestPath,
  cleartextManifest.replace(
    '<application ',
    '<application android:usesCleartextTraffic="true" ',
  ),
);
run(
  'sh',
  ['gradlew', '--no-daemon', '--max-workers=2', 'assembleRelease'],
  android,
);
const apk = resolve(android, 'app/build/outputs/apk/release/app-release.apk');
const tools = resolve(process.env.ANDROID_HOME, 'build-tools/36.0.0');
run(resolve(tools, 'apksigner'), ['verify', apk], android);
const entries = run('unzip', ['-Z1', apk], android, true);
if (
  !entries.includes('assets/index.android.bundle') ||
  !entries.includes('lib/arm64-v8a/')
) {
  throw new Error(
    'APK lacks bundled JavaScript or physical Android native libraries.',
  );
}
const packagedManifest = run(
  resolve(tools, 'aapt'),
  ['dump', 'xmltree', apk, 'AndroidManifest.xml'],
  android,
  true,
);
if (!/usesCleartextTraffic[^\n]*0xffffffff/.test(packagedManifest)) {
  throw new Error('The testing APK must permit its local HTTP Gateway.');
}
const bundle = spawnSync('unzip', ['-p', apk, 'assets/index.android.bundle'], {
  maxBuffer: 64 * 1024 * 1024,
});
if (
  bundle.status !== 0 ||
  !bundle.stdout.includes(Buffer.from(endpoint.origin))
) {
  throw new Error(
    'The bundled Gateway URL does not match the resolved local endpoint.',
  );
}
mkdirSync('/output', { recursive: true });
copyFileSync(apk, '/output/discordia-local.apk');
writeFileSync(
  '/output/build-info.json',
  JSON.stringify(
    {
      gateway_url: endpoint.origin,
      source_revision: process.env.APP_SOURCE_REVISION,
      source_dirty: process.env.APP_SOURCE_DIRTY === 'true',
      standalone: true,
      signing: 'local-testing-only',
    },
    null,
    2,
  ) + '\n',
);
