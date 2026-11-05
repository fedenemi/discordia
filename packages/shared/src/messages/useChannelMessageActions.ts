import { type ChannelMessage } from './channelMessages';
import { useRef } from 'react';
import { useChannelMessageEdit } from './useChannelMessageEdit';
import { useChannelMessageDelete } from './useChannelMessageDelete';
import { useChannelReactions } from './useChannelReactions';
import type { ChannelReactionUpdate } from './channelReactions';

type ActionArgs = Omit<
  Parameters<typeof useChannelMessageDelete>[0],
  'isEditing' | 'canManageMessages'
> & {
  canManageMessages?: boolean;
  generateRequestId: () => string;
  receiveReaction: (update: ChannelReactionUpdate) => void;
};

/**
 * Coordinate selections and pending reactions before either platform opens a control.
 * Editing owns its draft; deletion owns its confirmation; reactions own desired
 * membership. Shared exclusion preserves drafts and prevents contradictory intent.
 */
export function useChannelMessageActions(args: ActionArgs) {
  const reactionBlocked = useRef<() => boolean>(() => false);
  const isSending = () => args.isSending() || reactionBlocked.current();
  const edit = useChannelMessageEdit({ ...args, isSending });
  const deletion = useChannelMessageDelete({
    ...args,
    isSending,
    canManageMessages: args.canManageMessages === true,
    isEditing: edit.isEditing,
  });
  const reactions = useChannelReactions({
    ...args,
    isBusy: () =>
      args.isSending() || edit.isEditing() || deletion.isDeleteActive(),
  });
  reactionBlocked.current = reactions.isReactionBlocked;
  return {
    ...edit,
    ...deletion,
    ...reactions,
    startEdit(message: ChannelMessage) {
      if (deletion.isDeleteActive()) return;
      deletion.closeMessageActions();
      edit.startEdit(message);
    },
    canManageMessages: args.canManageMessages === true,
    isMutating: () =>
      edit.isSaving() || deletion.isDeleting() || reactions.isReactionBlocked(),
  };
}
