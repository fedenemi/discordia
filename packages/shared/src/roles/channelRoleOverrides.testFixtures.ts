import { vi } from 'vitest';
import type {
  ChannelRoleOverrides,
  ChannelRoleOverridesAdapter,
} from './channelRoleOverrides';
import { serverId, roleId } from './testFixtures';

export const channelId = '66666666-6666-4666-8666-666666666666';
export const otherChannelId = '77777777-7777-4777-8777-777777777777';
export const scope = { serverId, channelId, roleId };
export const snapshot: ChannelRoleOverrides = {
  ...scope,
  allow: ['view_channels'],
  deny: ['send_messages'],
  version: '1',
  accessVersion: '10',
};
export function wire(value: ChannelRoleOverrides = snapshot) {
  return {
    server_id: value.serverId,
    channel_id: value.channelId,
    role_id: value.roleId,
    allow: [...value.allow],
    deny: [...value.deny],
    version: value.version,
    access_version: value.accessVersion,
  };
}
export function overrideAdapter(): ChannelRoleOverridesAdapter {
  return {
    read: vi.fn(async () => snapshot),
    replace: vi.fn(async (target, input) => ({
      ...target,
      ...input,
      version: (BigInt(input.version) + 1n).toString(),
      accessVersion: '11',
    })),
  };
}
