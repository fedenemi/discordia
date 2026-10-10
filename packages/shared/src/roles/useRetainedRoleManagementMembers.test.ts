import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RoleError } from './roles';
import type { ServerMemberRef } from './memberRoles';
import { useRoleManagementMembers } from './memberRoleHooks';
import { useRetainedRoleManagementMembers } from './useRetainedRoleManagementMembers';

type Roster = ReturnType<typeof useRoleManagementMembers>;

const first: ServerMemberRef = {
  membershipId: '00000000-0000-4000-8000-000000000001',
  userId: '00000000-0000-4000-8000-000000000101',
};
const second: ServerMemberRef = {
  membershipId: '00000000-0000-4000-8000-000000000002',
  userId: '00000000-0000-4000-8000-000000000102',
};

function roster(
  members: readonly ServerMemberRef[],
  updates: Partial<Roster> = {},
): Roster {
  return {
    version: 1,
    members,
    loaded: true,
    loading: false,
    loadingMore: false,
    complete: false,
    stale: false,
    nextCursor: null,
    visitedCursors: [],
    hasMore: false,
    refresh: async () => undefined,
    loadMore: async () => undefined,
    ...updates,
  } as Roster;
}

describe('useRetainedRoleManagementMembers', () => {
  it.each(['first page', 'continuation page'])(
    'retires a replaced incarnation observed on a partial %s without dropping unrelated members',
    (page) => {
      const rejoined = {
        ...first,
        membershipId: '00000000-0000-4000-8000-000000000003',
      };
      const { result, rerender } = renderHook(
        ({ observed }: { observed: Roster }) =>
          useRetainedRoleManagementMembers(observed),
        {
          initialProps: {
            observed: roster([first, second], { complete: true }),
          },
        },
      );
      if (page === 'continuation page')
        act(() => rerender({ observed: roster([second]) }));
      act(() =>
        rerender({
          observed: roster(
            page === 'first page' ? [rejoined] : [second, rejoined],
          ),
        }),
      );
      expect(result.current).toEqual([second, rejoined]);
      expect(result.current).not.toContainEqual(first);
    },
  );

  it('keeps unchanged identities in retained order and appends new rows in page order', () => {
    const third = {
      membershipId: '00000000-0000-4000-8000-000000000003',
      userId: '00000000-0000-4000-8000-000000000103',
    };
    const fourth = {
      membershipId: '00000000-0000-4000-8000-000000000004',
      userId: '00000000-0000-4000-8000-000000000104',
    };
    const { result, rerender } = renderHook(
      ({ observed }: { observed: Roster }) =>
        useRetainedRoleManagementMembers(observed),
      { initialProps: { observed: roster([first, second]) } },
    );
    act(() => rerender({ observed: roster([second, fourth, third]) }));
    expect(result.current).toEqual([first, second, fourth, third]);
  });

  it('replaces every retained row with the complete roster in returned order', () => {
    const rejoined = {
      ...first,
      membershipId: '00000000-0000-4000-8000-000000000003',
    };
    const { result, rerender } = renderHook(
      ({ observed }: { observed: Roster }) =>
        useRetainedRoleManagementMembers(observed),
      { initialProps: { observed: roster([first, second]) } },
    );
    act(() => rerender({ observed: roster([rejoined], { complete: true }) }));
    expect(result.current).toEqual([rejoined]);
    act(() => rerender({ observed: roster([], { complete: true }) }));
    expect(result.current).toEqual([]);
  });

  it('retains omitted rows across partial pages and drops them on completion', () => {
    const page = [second];
    const { result, rerender } = renderHook(
      ({ observed }: { observed: Roster }) =>
        useRetainedRoleManagementMembers(observed),
      { initialProps: { observed: roster([first]) } },
    );
    expect(result.current.map((member) => member.membershipId)).toEqual([
      first.membershipId,
    ]);

    act(() => rerender({ observed: roster(page) }));
    expect(result.current.map((member) => member.membershipId)).toEqual([
      first.membershipId,
      second.membershipId,
    ]);

    act(() => rerender({ observed: roster(page, { complete: true }) }));
    expect(result.current).toEqual(page);
  });

  it('clears retained identities after access or integrity loss', () => {
    const { result, rerender } = renderHook(
      ({ observed }: { observed: Roster }) =>
        useRetainedRoleManagementMembers(observed),
      { initialProps: { observed: roster([first, second]) } },
    );
    expect(result.current).toHaveLength(2);
    act(() =>
      rerender({
        observed: roster([], {
          loaded: false,
          error: new RoleError('forbidden'),
        }),
      }),
    );
    expect(result.current).toEqual([]);
  });
});
