import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Keeps polling and refresh substitutes from coming back.
 *
 * Live state reaches the clients through the session socket
 * (`live/liveGateway.ts`); a screen reads again only when its event arrives or
 * the socket reconnects. This contract scans the application source for the
 * three ways that rule was broken before: timers that re-read, window or app
 * focus that re-reads, and buttons that ask the user to refresh.
 *
 * Each list below is a ratchet. A file not listed may not use the pattern, and a
 * listed file that stops using it must be removed from the list, so the lists
 * only shrink. Every entry says why it is allowed or what is still pending.
 */
// Vitest runs this workspace from packages/shared.
const root = resolve(process.cwd(), '../..');
const sourceRoots = ['apps/web/src', 'apps/mobile/src', 'packages/shared/src'];
const excluded =
  /\.test\.|\.contract\.|test-support|\.fixtures?\.|testFixtures|gateway-acceptance|__fixtures__/;

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !excluded.test(path) ? [path] : [];
  });
}

function filesMatching(pattern: RegExp): string[] {
  return sourceRoots
    .flatMap((directory) => sources(join(root, directory)))
    .filter((path) => pattern.test(readFileSync(path, 'utf8')))
    .map((path) => relative(root, path).replaceAll('\\', '/'))
    .sort();
}

describe('no polling or refresh substitutes', () => {
  it('uses interval timers only for local audio level sampling', () => {
    expect(filesMatching(/\bsetInterval\(/)).toEqual([
      // Samples local voice levels for the speaking indicator; no network.
      'apps/mobile/src/features/voice/useSpeaking.ts',
      'apps/web/src/features/voice/Voice.tsx',
    ]);
  });

  it('listens to window focus only where focus itself is the fact', () => {
    expect(filesMatching(/addEventListener\(\s*'focus'/)).toEqual([
      // Retries an unhealthy unread session on return; reads nothing while it is healthy.
      'apps/web/src/app/SignedIn.tsx',
      // A message counts as read only while the window is focused: focus is the input.
      'apps/web/src/features/messages/Conversation.tsx',
    ]);
  });

  it('reads web tab visibility only where visibility itself is the fact', () => {
    // A hidden tab keeps every connection open, so showing it again reads nothing.
    const web = filesMatching(/visibilitychange|visibilityState/).filter(
      (path) => path.startsWith('apps/web/'),
    );
    expect(web).toEqual([
      // Presence is the foreground state itself, in-page alerts need a visible
      // page, and an unhealthy unread session is retried on return.
      'apps/web/src/app/SignedIn.tsx',
      // A message counts as read only while the page is visible.
      'apps/web/src/features/messages/Conversation.tsx',
    ]);
  });

  it('reacts to mobile foreground or route focus only for lifecycle, never to re-read lists', () => {
    expect(filesMatching(/useFocusEffect|AppState\.addEventListener/)).toEqual([
      // Foreground flag: pauses reads and read receipts in background, dismisses a
      // call notice once its call is on screen. Returning re-reads no list.
      'apps/mobile/src/platform/useForeground.ts',
      // Leaves voice or stops the camera when the screen is not visible.
      'apps/mobile/src/platform/voiceVisibility.ts',
      // Suspends the unread, presence, direct-message and call owners in background.
      'apps/mobile/src/shell/Providers.tsx',
    ]);
  });

  it('offers no refresh buttons for live state', () => {
    // "Actualizar contraseña" changes a password; it is not a refresh.
    const refreshLabel =
      /Actualizar(?! contraseña)|Recargar|Refrescar|Volver a cargar/;
    // Search and metrics are queries re-run on demand, but neither labels its
    // control as a refresh, so no file is listed.
    expect(filesMatching(refreshLabel)).toEqual([]);
  });
});
