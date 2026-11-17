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
      // Unread checkpoint protocol; replaced together with unread counts (DIS-391 remainder).
      'apps/web/src/core/webUnreadLiveAdapter.ts',
      // A message counts as read only while the window is focused: focus is the input.
      'apps/web/src/features/messages/useViewedReadProgress.ts',
      // Pending: an open public profile has no live event of its own yet.
      'apps/web/src/features/profile/ConnectedPublicProfile.tsx',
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
      // Unread checkpoint protocol; replaced together with unread counts.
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
      // Pending: an open public profile has no live event of its own yet.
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

  it('offers no refresh buttons beyond the ones still pending removal', () => {
    // "Actualizar contraseña" changes a password; it is not a refresh.
    const refreshLabel =
      /Actualizar(?! contraseña)|Recargar|Refrescar|Volver a cargar/;
    expect(filesMatching(refreshLabel)).toEqual([
      // Query results, re-run on demand; not live state.
      'apps/mobile/src/features/messages/MessageSearch.tsx',
      // Pending removal: these lists already follow live events (DIS-394 remainder).
      'apps/mobile/src/features/servers/ChannelPermissionsPanel.tsx',
      'apps/mobile/src/features/servers/DefaultRolePanel.tsx',
      'apps/mobile/src/features/servers/DeleteChannelConfirmation.tsx',
      'apps/mobile/src/features/servers/ForbiddenWordsPanel.tsx',
      'apps/mobile/src/features/servers/InvitationsPanel.tsx',
      'apps/mobile/src/features/servers/ModerationAudit.tsx',
      'apps/mobile/src/features/servers/ModerationReports.tsx',
      // Notification mutes and preferences send no live event yet.
      'apps/mobile/src/features/servers/NotificationMutes.tsx',
      'apps/mobile/src/features/servers/OwnServerRoles.tsx',
      'apps/mobile/src/features/servers/OwnershipTransferPanel.tsx',
      'apps/mobile/src/features/servers/RolePermissionCatalog.tsx',
      'apps/mobile/src/features/servers/ServerDeletion.tsx',
      // Metrics are a query over a period, re-run on demand; not live state.
      'apps/mobile/src/features/servers/ServerMetricsPanel.tsx',
      'apps/mobile/src/features/servers/ServerSettingsPanel.tsx',
      'apps/mobile/src/features/userBlocks/BlockedUsersPanel.tsx',
      // Query results, re-run on demand; not live state.
      'apps/web/src/features/messages/MessageSearch.tsx',
      // Pending removal: these lists already follow live events (DIS-394 remainder).
      'apps/web/src/features/servers/BanCatalog.tsx',
      'apps/web/src/features/servers/ChannelGroups.tsx',
      'apps/web/src/features/servers/ChannelManagementBoard.tsx',
      'apps/web/src/features/servers/ChannelPermissionsPanel.tsx',
      'apps/web/src/features/servers/DefaultRolePanel.tsx',
      'apps/web/src/features/servers/DeleteChannelConfirmation.tsx',
      'apps/web/src/features/servers/ForbiddenWordsPanel.tsx',
      'apps/web/src/features/servers/InvitationsPanel.tsx',
      'apps/web/src/features/servers/MemberRolesPanel.tsx',
      'apps/web/src/features/servers/ModerationAudit.tsx',
      'apps/web/src/features/servers/ModerationPanel.tsx',
      'apps/web/src/features/servers/ModerationReports.tsx',
      // Notification mutes and preferences send no live event yet.
      'apps/web/src/features/servers/NotificationMutes.tsx',
      'apps/web/src/features/servers/OwnServerRoles.tsx',
      'apps/web/src/features/servers/OwnershipTransferPanel.tsx',
      'apps/web/src/features/servers/RolePermissionCatalog.tsx',
      'apps/web/src/features/servers/ServerDeletion.tsx',
      // Metrics are a query over a period, re-run on demand; not live state.
      'apps/web/src/features/servers/ServerMetricsPanel.tsx',
      'apps/web/src/features/servers/ServerSettingsPanel.tsx',
      'apps/web/src/features/userBlocks/BlockedUsersPanel.tsx',
    ]);
  });
});
