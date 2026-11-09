import { useMemo } from 'react';
import type {
  ProfileNamesReader,
  ProfileSummariesReader,
} from '../profile/gatewayProfileNames';
import type { ChannelMessage } from './channelMessages';
import type { MentionOption } from './mentionOptions';
import { mentionKey } from './mentions';
import {
  useChannelAuthorNames,
  useChannelAuthorSummaries,
} from './useChannelAuthorNames';

/** Reuse the channel/login profile owner for approved user targets only.
 * Known role names come from selector/catalog data supplied by the caller.
 * Missing names remain absent, preserving the renderer's UUID fallback.
 */
export function useMessageMentionNames(
  serverId: string,
  channelId: string,
  messages: readonly ChannelMessage[],
  reader?: ProfileNamesReader,
  roles: readonly MentionOption[] = [],
  summariesReader?: ProfileSummariesReader,
) {
  const users = useMemo(
    () =>
      messages.flatMap((message) =>
        (message.mentions ?? []).flatMap((target) =>
          target.kind === 'user'
            ? [{ ...message, authorId: target.targetId, own: false }]
            : [],
        ),
      ),
    [messages],
  );
  const effectiveSummaries = summariesReader ?? reader?.readSummaries;
  const authorNames = useChannelAuthorNames(
    serverId,
    channelId,
    users,
    effectiveSummaries ? undefined : reader,
  );
  const authorSummaries = useChannelAuthorSummaries(
    serverId,
    channelId,
    users,
    effectiveSummaries,
  );
  return useMemo(
    () =>
      new Map([
        ...[...authorNames].map(
          ([id, name]) =>
            [mentionKey({ kind: 'user', targetId: id }), name] as const,
        ),
        ...[...authorSummaries].map(
          ([id, profile]) =>
            [
              mentionKey({ kind: 'user', targetId: id }),
              profile.displayName,
            ] as const,
        ),
        ...roles.flatMap((role) =>
          role.kind === 'role' ? [[mentionKey(role), role.name] as const] : [],
        ),
      ]),
    [authorNames, authorSummaries, roles],
  );
}
