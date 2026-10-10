import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ServerMemberRef } from './memberRoles';
import type {
  NameRead,
  NameRuntimeState,
  NameState,
} from './memberRoleNames.types';
import { emptyNameState } from './memberRoleNames.utils';

function useNameReadLifecycle() {
  const mounted = useRef(false);
  const activeReads = useRef(new Set<NameRead>());
  const automaticRead = useRef<NameRead | undefined>(undefined);
  const retries = useRef(new Map<string, NameRead>());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const read of activeReads.current) read.controller.abort();
      activeReads.current.clear();
      automaticRead.current = undefined;
      retries.current.clear();
    };
  }, []);
  return useMemo(
    () => ({ mounted, activeReads, automaticRead, retries }),
    [activeReads, automaticRead, mounted, retries],
  );
}

function useNameObservation(
  scopeVersion: number,
  mounted: { current: boolean },
  scopeVersionRef: { current: number },
) {
  const initial = useRef(emptyNameState(scopeVersion));
  const stateRef = useRef(initial.current);
  const [stored, setStored] = useState<NameState>(initial.current);
  const commit = useCallback(
    (version: number, change: (previous: NameState) => NameState) => {
      if (!mounted.current || scopeVersionRef.current !== version) return;
      const previous =
        stateRef.current.scopeVersion === version
          ? stateRef.current
          : emptyNameState(version);
      const next = change(previous);
      stateRef.current = next;
      setStored(next);
    },
    [mounted, scopeVersionRef],
  );
  const observation = useMemo(() => ({ stateRef, commit }), [commit, stateRef]);
  return { observation, stored };
}

/** Own live request identities and the in-memory observation for one panel. */
export function useMemberRoleNameRuntime(
  scopeVersion: number,
  membersKey: string,
  members: readonly ServerMemberRef[],
): NameRuntimeState {
  const scopeVersionRef = useRef(scopeVersion);
  const membersKeyRef = useRef(membersKey);
  const membersRef = useRef(new Map<string, ServerMemberRef>());
  const lifecycle = useNameReadLifecycle();
  const { observation, stored } = useNameObservation(
    scopeVersion,
    lifecycle.mounted,
    scopeVersionRef,
  );

  scopeVersionRef.current = scopeVersion;
  membersKeyRef.current = membersKey;
  membersRef.current = new Map(
    members.map((member) => [member.membershipId, member]),
  );

  const runtime = useMemo(
    () => ({
      stateRef: observation.stateRef,
      scopeVersionRef,
      membersKeyRef,
      membersRef,
      ...lifecycle,
      commit: observation.commit,
    }),
    [lifecycle, membersKeyRef, membersRef, observation, scopeVersionRef],
  );
  return { runtime, stored };
}
