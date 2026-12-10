import type { MutableRefObject } from 'react';
import type { ServerMemberRef } from './memberRoles';

export type MemberRoleName =
  | Readonly<{ status: 'loading' | 'missing' | 'failed' }>
  | Readonly<{
      status: 'resolved';
      displayName: string;
      avatarUrl?: string | null;
      customStatus?: string;
    }>;

export type MemberRoleNames = Readonly<{
  names: ReadonlyMap<string, MemberRoleName>;
  loading: boolean;
  retry(membershipId: string): Promise<void>;
}>;

export type NameState = Readonly<{
  scopeVersion: number;
  names: ReadonlyMap<string, MemberRoleName>;
  memberUserIds: ReadonlyMap<string, string>;
  loading: boolean;
}>;

export type NameRead = {
  scopeVersion: number;
  membersKey: string;
  controller: AbortController;
  promise?: Promise<void>;
};

export type NameRuntime = Readonly<{
  stateRef: MutableRefObject<NameState>;
  scopeVersionRef: MutableRefObject<number>;
  membersKeyRef: MutableRefObject<string>;
  membersRef: MutableRefObject<Map<string, ServerMemberRef>>;
  mounted: MutableRefObject<boolean>;
  activeReads: MutableRefObject<Set<NameRead>>;
  automaticRead: MutableRefObject<NameRead | undefined>;
  retries: MutableRefObject<Map<string, NameRead>>;
  commit(version: number, change: (previous: NameState) => NameState): void;
}>;

export type NameRuntimeState = Readonly<{
  runtime: NameRuntime;
  stored: NameState;
}>;
