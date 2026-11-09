import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { subscribeToSession } from '../auth/activeSession';
import { serverSessionKey } from '../servers/serverRetirement';
import {
  emptyMentionDraft,
  selectMention,
  serializeMentionDraft,
  updateMentionText,
  validateMentionContent,
  type MentionDraft,
} from './mentionComposer';
import type { MentionTarget } from './mentions';

/** One composer per channel/login. Token rotation and reconnects keep the draft;
 * scope replacement masks it during render and fences callbacks from old controls.
 * The existing channel sender owns acknowledgement and stable retry identity.
 */
export function useMentionComposer(destination: string) {
  const login = useSyncExternalStore(
    subscribeToSession,
    serverSessionKey,
    () => null,
  );
  const scope = useMemo(() => ({}), [destination, login]);
  const current = useRef(scope);
  current.current = scope;
  const [stored, store] = useState({ scope, value: emptyMentionDraft() });
  const value = stored.scope === scope ? stored.value : emptyMentionDraft();
  const update = (change: (draft: MentionDraft) => MentionDraft) => {
    store((previous) =>
      current.current === scope
        ? {
            scope,
            value: change(
              previous.scope === scope ? previous.value : emptyMentionDraft(),
            ),
          }
        : previous,
    );
  };
  const serialized = serializeMentionDraft(value);
  return {
    ...value,
    serialized,
    validationError: validateMentionContent(serialized),
    setText: (text: string, cursor?: number) =>
      update((draft) => updateMentionText(draft, text, cursor)),
    setCursor: (cursor: number) =>
      update((draft) => updateMentionText(draft, draft.text, cursor)),
    select: (
      target: MentionTarget,
      label: string,
      start?: number,
      end?: number,
    ) => update((draft) => selectMention(draft, target, label, start, end)),
    clear: () => update(emptyMentionDraft),
  };
}
