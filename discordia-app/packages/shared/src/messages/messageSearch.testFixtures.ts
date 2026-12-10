import type { MessageSearchItem } from './messageSearch';
import type { ServerDetail } from '../servers/servers';
import { serverId, session } from '../roles/testFixtures';
export { serverId, session };
export const channelId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const authorId = session.identity.userId;
export const item: MessageSearchItem = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  serverId,
  channelId,
  authorId,
  content: 'Hola desde el servidor',
  attachments: [],
  createdAt: '2026-10-20T12:00:00Z',
  editedAt: null,
  revision: 0,
  sequence: 12,
};
export const wireItem = {
  id: item.id,
  server_id: serverId,
  channel_id: channelId,
  author_id: authorId,
  content: item.content,
  created_at: item.createdAt,
  edited_at: null,
  revision: 0,
  sequence: 12,
};
export const searchServer: ServerDetail = {
  id: serverId,
  name: 'Comunidad',
  ownerMembershipId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  orderVersion: '1',
  categories: [],
  channels: [
    { id: channelId, name: 'general', kind: 'text', position: 0, version: 1 },
  ],
};
