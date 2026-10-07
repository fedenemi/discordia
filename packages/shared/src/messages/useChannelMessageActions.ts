import { type ChannelMessage } from './channelMessages';
import { useChannelMessageEdit } from './useChannelMessageEdit';
import { useChannelMessageDelete } from './useChannelMessageDelete';

type ActionArgs = Omit<
  Parameters<typeof useChannelMessageDelete>[0],
  'isEditing' | 'canManageMessages'
> & { canManageMessages?: boolean };

/**
 * Coordinate the two message selections before either platform opens a control.
 * Editing owns its draft; deletion owns its confirmation. Sharing the exclusion
 * here prevents either UI from replacing an unsent editor or an active confirmation.
 */
export function useChannelMessageActions(args: ActionArgs) {
  const edit = useChannelMessageEdit(args);
  const deletion = useChannelMessageDelete({
    ...args,
    canManageMessages: args.canManageMessages === true,
    isEditing: edit.isEditing,
  });
  return {
    ...edit,
    ...deletion,
    startEdit(message: ChannelMessage) {
      if (deletion.isDeleteActive()) return;
      deletion.closeMessageActions();
      edit.startEdit(message);
    },
    canManageMessages: args.canManageMessages === true,
    isMutating: () => edit.isSaving() || deletion.isDeleting(),
  };
}
