import { isValidElement, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  type RolesAdapter,
} from '@discordia/shared';
import {
  serverId,
  roleId,
  wireRole,
  session,
} from '../../../packages/shared/src/roles/testFixtures';
import { App } from './App';

const root = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock('react-dom/client', () => ({ createRoot: vi.fn(() => root) }));
vi.mock('./core/config', () => ({
  loadWebConfig: () => ({ apiBaseUrl: 'https://gateway.example.test' }),
  loadWebPushConfig: () => undefined,
}));
vi.mock('./core/sessionUserStorage', () => ({
  restoreSessionUser: vi.fn().mockResolvedValue(undefined),
  forgetSessionUser: vi.fn(),
}));

function findApp(node: ReactNode): { rolesAdapter?: RolesAdapter } | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findApp(child);
      if (found) return found;
    }
    return undefined;
  }
  if (
    !isValidElement<{ children?: ReactNode; rolesAdapter?: RolesAdapter }>(node)
  )
    return undefined;
  return node.type === App ? node.props : findApp(node.props.children);
}
afterEach(() => {
  clearActiveSession();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it('supplies a real configured Gateway roles adapter from the production Web composition (DIS-188)', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  window.history.replaceState(null, '', '/login');
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          roles: [wireRole],
          access_version: '1',
          next_cursor: null,
        }),
        { status: 200 },
      ),
    )
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ ...wireRole, is_default: true }), {
        status: 200,
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  await import('./main');
  await vi.waitFor(() => expect(root.render).toHaveBeenCalledOnce());
  const props = findApp(root.render.mock.calls[0][0]);
  expect(props?.rolesAdapter).toBeDefined();
  if (!props?.rolesAdapter)
    throw new Error('Production App must receive its Gateway roles adapter');
  setActiveSession(session);
  const signal = new AbortController().signal;
  await props.rolesAdapter.list(serverId, null, signal);
  await props.rolesAdapter.selectDefault(serverId, { roleId }, signal);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher).toHaveBeenNthCalledWith(
    1,
    'https://gateway.example.test/api/v1/servers/' +
      serverId +
      '/roles?limit=50',
    expect.objectContaining({ method: 'GET' }),
  );
  expect(fetcher).toHaveBeenNthCalledWith(
    2,
    'https://gateway.example.test/api/v1/servers/' + serverId + '/default-role',
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ role_id: roleId }),
    }),
  );
});
