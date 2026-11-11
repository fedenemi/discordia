/** Portable examples for both platform presentations, requiring no backend. */
import type { MentionDraft } from './mentionComposer';
import type { MentionOptionPage } from './mentionOptions';
import type { ChannelMessage } from './channelMessages';
export const mentionUserId = '10000000-0000-4000-8000-000000000001';
export const mentionRoleId = '10000000-0000-4000-8000-000000000002';
export const mentionUser = { kind: 'user', targetId: mentionUserId } as const;
export const mentionRole = { kind: 'role', targetId: mentionRoleId } as const;
export const mentionNames = new Map([[mentionUserId, 'Lucía 🚀']]);
export const mentionUserPage: MentionOptionPage = {
  options: [mentionUser],
  nextCursor: null,
  canMentionEveryone: false,
};
export const mentionRolePage: MentionOptionPage = {
  options: [{ ...mentionRole, name: 'Engineers' }],
  nextCursor: null,
  canMentionEveryone: true,
};
export const mentionDraftFixture: MentionDraft = {
  text: 'Hola @Lucía 🚀',
  cursor: 14,
  references: [{ start: 5, end: 14, target: mentionUser }],
};
export const mentionMessageFixture: ChannelMessage = {
  id: 'message-mention-fixture',
  serverId: '20000000-0000-4000-8000-000000000001',
  channelId: '20000000-0000-4000-8000-000000000002',
  authorId: mentionUserId,
  clientMessageId: '30000000-0000-4000-8000-000000000001',
  sequence: 1,
  content: `Hola <@${mentionUserId}> @everyone`,
  mentions: [mentionUser],
  createdAt: '2026-11-08T12:00:00Z',
  own: false,
};
