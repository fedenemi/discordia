// apps/web/src/core/navigation/routes.ts

export const ROUTES = {
  LOGIN: '/login',
  REGISTER: '/register',
  RECOVER: '/recover',
  RESET_PASSWORD: '/reset-password',
  INVITE: '/invite',
  PROFILE: '/profile',
  HOME: '/home',
  CHATS: '/chats',
  NOTIFICATIONS: '/notifications',
} as const;

export const HOME_CHILD_SEGMENTS = {
  CREATE_SERVER: 'create',
  SERVER: 'server/:serverId',
} as const;

export function serverPath(serverId: string): string {
  return `${ROUTES.HOME}/server/${encodeURIComponent(serverId)}`;
}

export function channelPath(serverId: string, channelId: string): string {
  const params = new URLSearchParams({ channel: channelId });
  return `${serverPath(serverId)}?${params.toString()}`;
}

export function createServerPath(): string {
  return `${ROUTES.HOME}/${HOME_CHILD_SEGMENTS.CREATE_SERVER}`;
}
