import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Keeps both clients wired to the shared session-expiry handling.
 *
 * A rejected session is only noticed on calls that go through the session-aware
 * `fetch` (`auth/sessionFetch.ts`), and each platform injects it adapter by
 * adapter. An adapter left on the global `fetch` fails with its own inline
 * error and the user stays in a workspace that no longer works, which no
 * behavioural test of the shared code can see. The Android client has no
 * component tests, so the wiring of both clients is checked from source.
 */
// Vitest runs this workspace from packages/shared.
const root = resolve(process.cwd(), '../..');
const platforms = ['apps/web/src/platform', 'apps/mobile/src/platform'];
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

/**
 * Adapters that only open a WebSocket. The Gateway checks a socket at its
 * handshake, where a browser cannot read the status, so a revoked session is
 * noticed through the platform status read instead (`usePlatformStatus`).
 */
const socketOnly = [
  'createGatewayNavigationLiveAdapter',
  'createGatewayPresenceAdapter',
  'createGatewaySettingsLiveAdapter',
  'createGatewayUnreadLiveAdapter',
  // Also reads profile summaries for its rosters, on the global fetch.
  'createGatewayVoicePresenceAdapter',
];

/** The argument text of every `createGateway…(` call, by constructor name. */
function gatewayCalls(source: string): [name: string, args: string][] {
  const calls: [string, string][] = [];
  for (const match of source.matchAll(/\b(createGateway\w+)\(/g)) {
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    while (depth > 0 && end < source.length) {
      if (source[end] === '(') depth += 1;
      if (source[end] === ')') depth -= 1;
      end += 1;
    }
    calls.push([match[1]!, source.slice(start, end - 1)]);
  }
  return calls;
}

describe.each(platforms)('session expiry wiring in %s', (platform) => {
  it('gives the session-aware fetch to every adapter that makes HTTP calls', () => {
    const calls = gatewayCalls(read(`${platform}/services.ts`));
    const unguarded = calls
      .filter(([, args]) => !/\bsessionFetch\b/.test(args))
      .map(([name]) => name);

    expect(calls.length).toBeGreaterThan(20);
    expect([...new Set(unguarded)].sort()).toEqual(socketOnly);
  });

  it('renews through the single-flight owner and reports a rejection as expiry', () => {
    const session = read(`${platform}/session.ts`);

    expect(session).toMatch(
      /createSessionFetch\(\{\s*refreshNow: sessionRefresh\.refreshNow,?\s*\}\)/,
    );
    expect(session).toMatch(/onInvalid: (\(\) => \{\s*)?expireActiveSession\b/);
    expect(session).toMatch(
      /createGatewayPlatformStatusReader\(\s*apiBaseUrl,\s*sessionFetch,?\s*\)/,
    );
  });

  it('forgets the expiry on logout, before the session is cleared', () => {
    const session = read(`${platform}/session.ts`);
    const logOut = session.slice(session.indexOf('function logOut'));

    expect(logOut).toMatch(
      /forgetExpiredSession\(\);\s*clearActiveSession\(\);/,
    );
  });
});
