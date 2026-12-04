import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  INVALID_ORIGIN,
  resolveAndroidBuildTarget,
} from './android-build-target.mjs';

test('a LAN IPv4 HTTP origin is a cleartext local testing build', () => {
  assert.deepEqual(resolveAndroidBuildTarget('http://192.168.0.20:18006'), {
    origin: 'http://192.168.0.20:18006',
    cleartext: true,
  });
});

test('an HTTPS origin is a TLS-only build for a deployed Gateway', () => {
  assert.deepEqual(resolveAndroidBuildTarget('https://gateway.example.com'), {
    origin: 'https://gateway.example.com',
    cleartext: false,
  });
  assert.deepEqual(resolveAndroidBuildTarget('https://gateway.example.com/'), {
    origin: 'https://gateway.example.com',
    cleartext: false,
  });
  assert.equal(
    resolveAndroidBuildTarget('https://gateway.example.com:8443').origin,
    'https://gateway.example.com:8443',
  );
});

test('cleartext is never granted to a host name', () => {
  for (const origin of ['http://gateway.example.com', 'http://localhost']) {
    assert.throws(() => resolveAndroidBuildTarget(origin), {
      message: INVALID_ORIGIN,
    });
  }
});

test('missing, malformed and decorated origins are rejected', () => {
  const rejected = [
    undefined,
    '',
    'gateway.example.com',
    'ftp://192.168.0.20',
    'https://user:secret@gateway.example.com',
    'https://gateway.example.com/api',
    'https://gateway.example.com/?debug=1',
    'https://gateway.example.com/#fragment',
    'http://192.168.0.20:18006/api',
  ];
  for (const origin of rejected) {
    assert.throws(() => resolveAndroidBuildTarget(origin), {
      message: INVALID_ORIGIN,
    });
  }
});
