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
      // Samples the local microphone level for the speaking indicator; no network.
      'apps/mobile/src/features/voice/MobileVoiceActivity.ts',
      'apps/web/src/features/voice/VoiceActivity.ts',
    ]);
  });

  it('listens to window focus only where focus itself is the fact', () => {
    expect(filesMatching(/addEventListener\(\s*'focus'/)).toEqual([
      // Retries an unhealthy unread session on return; reads nothing while it is healthy.
      'apps/web/src/core/webUnreadLiveAdapter.ts',
      // A message counts as read only while the window is focused: focus is the input.
      'apps/web/src/features/messages/useViewedReadProgress.ts',
    ]);
  });

  it('reads web tab visibility only where visibility itself is the fact', () => {
    // A hidden tab keeps every connection open, so showing it again reads nothing.
    const web = filesMatching(/visibilitychange|visibilityState/).filter(
      (path) => path.startsWith('apps/web/'),
    );
    expect(web).toEqual([
      // Presence is the foreground state itself.
      'apps/web/src/core/webPresence.ts',
      // A download may only start from a visible page.
      'apps/web/src/core/webServerMetricsExport.ts',
      // Retries an unhealthy unread session on return; reads nothing while it is healthy.
      'apps/web/src/core/webUnreadLiveAdapter.ts',
      // A message counts as read only while the page is visible.
      'apps/web/src/features/messages/useViewedReadProgress.ts',
      // Entries count as seen only while the page is visible; the list stays live.
      'apps/web/src/features/notifications/ConnectedNotificationCenter.tsx',
      // In-page alerts are shown only on a visible page.
      'apps/web/src/main.tsx',
    ]);
  });

  it('reacts to mobile foreground or route focus only for lifecycle, never to re-read lists', () => {
    expect(filesMatching(/useFocusEffect|AppState\.addEventListener/)).toEqual([
      // Redirect decision on entry; reads nothing.
      'apps/mobile/src/app/index.tsx',
      // Presence is the foreground state itself.
      'apps/mobile/src/core/MobilePresence.tsx',
      // Closes the metadata feed in background and reopens it in foreground.
      'apps/mobile/src/core/MobileServerMetadataLifecycle.tsx',
      // Suspends the unread session in background and resumes it in foreground.
      'apps/mobile/src/core/mobileUnreadLiveAdapter.ts',
      // Suspends the direct-message socket in background; Back handling.
      'apps/mobile/src/features/directMessages/DirectSession.tsx',
      // Closes the search sheet on blur; pauses while backgrounded.
      'apps/mobile/src/features/messages/MessageSearch.tsx',
      // A message counts as read only while the app is active.
      'apps/mobile/src/features/messages/useViewedReadProgress.ts',
      // Pauses history reads in background; Back handling.
      'apps/mobile/src/features/notifications/ConnectedNotificationCenter.tsx',
      // Pauses status reads in background.
      'apps/mobile/src/features/platformStatus/PlatformStatus.tsx',
      // Ends or hides a call when the app leaves the foreground.
      'apps/mobile/src/features/privateCalls/PrivateCalls.tsx',
      // Retires the open profile's read in background; it follows its live event otherwise.
      'apps/mobile/src/features/profile/ConnectedPublicProfile.tsx',
      // Pauses the deletion status read in background.
      'apps/mobile/src/features/servers/ServerDeletion.tsx',
      // Route guards and Back handling; reads nothing.
      'apps/mobile/src/features/servers/ServersScreen.tsx',
      // Rail open/close state on route focus; reads nothing.
      'apps/mobile/src/features/servers/useServerRail.ts',
      // Cancels an image pick when the app is backgrounded.
      'apps/mobile/src/features/servers/useSettingsImages.ts',
      // Voice presence is shown only while the screen is visible.
      'apps/mobile/src/features/servers/useVoicePresenceVisibility.ts',
      // Leaves or mutes voice when the screen is not visible.
      'apps/mobile/src/features/voice/VoiceChannel.tsx',
    ]);
  });

  it('offers no refresh buttons for live state', () => {
    // "Actualizar contraseña" changes a password; it is not a refresh.
    const refreshLabel =
      /Actualizar(?! contraseña)|Recargar|Refrescar|Volver a cargar/;
    expect(filesMatching(refreshLabel)).toEqual([
      // Query results, re-run on demand; not live state.
      'apps/mobile/src/features/messages/MessageSearch.tsx',
      // Metrics are a query over a period, re-run on demand; not live state.
      'apps/mobile/src/features/servers/ServerMetricsPanel.tsx',
      // Query results, re-run on demand; not live state.
      'apps/web/src/features/messages/MessageSearch.tsx',
      // Metrics are a query over a period, re-run on demand; not live state.
      'apps/web/src/features/servers/ServerMetricsPanel.tsx',
    ]);
  });
});
