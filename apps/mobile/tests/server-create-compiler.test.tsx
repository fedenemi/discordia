import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import React, { act, createElement } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as shared from '@discordia/shared';
import { useServerNavigation } from '../../../packages/shared/src/servers/useServerNavigation';
import * as serverRetirement from '../../../packages/shared/src/servers/serverRetirement';
import { session } from '../../../packages/shared/src/notifications/unreadLive.test-support';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mobileRequire = createRequire(import.meta.url);
type CreateForm = ReturnType<typeof shared.useCreateServer>;
type CompiledHooks = {
  useCreateServer?: typeof shared.useCreateServer;
  useServerList?: typeof shared.useServerList;
};
let useCompiledServerList: typeof shared.useServerList;
const babel = mobileRequire('@babel/core') as {
  transformFileSync(
    filename: string,
    options: Record<string, unknown>,
  ): { code?: string | null } | null;
};

/** Load the current hook through Expo's Android release transform, not a copy.
 *
 * Keep React and the shared session/adapter modules identical to the renderer's
 * instances. This exercises the compiler's real memo cache and hook chain while
 * avoiding native modules, Metro, generated files, or production config changes.
 */
function loadCompiledHook(): typeof shared.useCreateServer {
  const config = JSON.parse(
    readFileSync(new URL('../app.json', import.meta.url), 'utf8'),
  );
  expect(config.expo.experiments.reactCompiler).toBe(true);
  expect(mobileRequire('react')).toBe(React);
  const filename = fileURLToPath(
    new URL('../../../packages/shared/src/servers/hooks.ts', import.meta.url),
  );
  const transformed = babel.transformFileSync(filename, {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    babelrc: false,
    configFile: false,
    presets: [[mobileRequire.resolve('babel-preset-expo'), {}]],
    envName: 'production',
    caller: {
      name: 'metro',
      platform: 'android',
      engine: 'hermes',
      isDev: false,
      isNodeModule: false,
      supportsReactCompiler: config.expo.experiments.reactCompiler,
      supportsStaticESM: false,
    },
  });
  if (!transformed?.code) throw new Error('Expo did not emit the server hooks');
  expect(transformed.code).toContain('react/compiler-runtime');
  const dependencies: Record<string, unknown> = {
    react: React,
    '../auth/activeSession': shared,
    '../live/LiveGatewayProvider': shared,
    './mockServersAdapter': shared,
    './servers': shared,
    './useServerNavigation': { useServerNavigation },
    './serverRetirement': serverRetirement,
    './serverMetadataSession': shared,
  };
  const module: { exports: CompiledHooks } = { exports: {} };
  const load = (name: string) =>
    Object.hasOwn(dependencies, name) ? dependencies[name] : mobileRequire(name);
  compileFunction(transformed.code, ['require', 'module', 'exports'], { filename })(
    load,
    module,
    module.exports,
  );
  if (!module.exports.useCreateServer) throw new Error('Compiled hook export is missing');
  if (!module.exports.useServerList) throw new Error('Compiled list export is missing');
  useCompiledServerList = module.exports.useServerList;
  return module.exports.useCreateServer;
}

let useCompiledCreateServer: typeof shared.useCreateServer;
let view: Root | undefined;
let renderErrors: unknown[];
let adapter: shared.ServersAdapter;
const created = vi.fn();
const requestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const uuid = vi.fn(() => requestId);
const detail: shared.ServerDetail = {
  id: 'server-1',
  name: 'Android study',
  ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  orderVersion: '1',
  categories: [],
  channels: [],
};
const create = vi.fn(async (_input: shared.CreateServerInput) => detail);

function Harness() {
  const form = useCompiledCreateServer(created, adapter, uuid);
  return createElement('CreateServerForm', { form });
}

function currentForm(): CreateForm {
  expect(renderErrors).toEqual([]);
  const forms = view?.container.queryAll(node => node.type === 'CreateServerForm');
  expect(forms).toHaveLength(1);
  return forms![0].props.form as CreateForm;
}

async function update(change: (form: CreateForm) => void) {
  await act(async () => change(currentForm()));
  return currentForm();
}

beforeAll(() => {
  useCompiledCreateServer = loadCompiledHook();
}, 30_000);

beforeEach(async () => {
  vi.clearAllMocks();
  shared.clearActiveSession();
  shared.setAuthenticatedUser({ displayName: 'Demo', email: 'demo@example.test' });
  adapter = { ...shared.mockServersAdapter, create };
  renderErrors = [];
  view = createRoot({
    onCaughtError: error => renderErrors.push(error),
    onUncaughtError: error => renderErrors.push(error),
    onRecoverableError: error => renderErrors.push(error),
  });
  await act(async () => view!.render(<Harness />));
});

afterEach(async () => {
  if (view) await act(async () => view!.unmount());
  view = undefined;
  shared.clearActiveSession();
});

describe('Android release-compiled server creation (DIS-265)', () => {
  it('keeps the hook chain stable while editing and submitting without an icon', async () => {
    expect(currentForm().name).toBe('');
    for (const name of ['Android', 'Android without icon', 'Android study']) {
      const form = await update(state => state.setName(name));
      expect(form.name).toBe(name);
      expect(form.icon).toBeUndefined();
    }
    expect(create).not.toHaveBeenCalled();
    await act(async () => currentForm().submit());
    expect(currentForm().busy).toBe(false);
    expect(create).toHaveBeenCalledExactlyOnceWith({ name: detail.name, requestId });
    expect(uuid).toHaveBeenCalledOnce();
    expect(created).toHaveBeenCalledExactlyOnceWith(detail);
  });

  it.each([
    ['image/png', 'png'],
    ['image/jpeg', 'jpg'],
    ['image/webp', 'webp'],
  ])(
    'keeps the hook chain stable across %s selection and replacement',
    async (mimeType, ext) => {
      const icon: shared.ServerIconUpload = {
        kind: 'native',
        uri: `file:///icon.${ext}`,
        fileName: `icon.${ext}`,
        mimeType,
        size: 16,
      };
      let form = await update(state => state.setIcon(icon));
      expect(form.icon).toEqual(icon);
      form = await update(state => state.setName('Android icon'));
      expect(form.name).toBe('Android icon');
      const replacement = { ...icon, uri: `file:///replacement.${ext}` };
      form = await update(state => state.setIcon(replacement));
      expect(form.icon).toEqual(replacement);
      form = await update(state => state.setIcon(undefined));
      expect(form.icon).toBeUndefined();
      form = await update(state => state.setName(detail.name));
      expect(form.name).toBe(detail.name);
      form = await update(state => state.setIcon(replacement));
      expect(form.icon).toEqual(replacement);
      expect(create).not.toHaveBeenCalled();
      await act(async () => currentForm().submit());
      expect(currentForm().busy).toBe(false);
      expect(create).toHaveBeenCalledExactlyOnceWith({
        name: detail.name,
        requestId,
        icon: replacement,
      });
      expect(uuid).toHaveBeenCalledOnce();
      expect(created).toHaveBeenCalledExactlyOnceWith(detail);
    },
  );
});

it('keeps live metadata reactive while terminal exclusion wins over a pending list read', async () => {
  shared.setActiveSession(session);
  const baseline = { ...detail, settingsVersion: '7' };
  const list = vi.fn().mockResolvedValueOnce({ servers: [baseline], nextCursor: null });
  list.mockImplementation(() => new Promise(() => {}));
  adapter = { ...adapter, list };
  function ListHarness() {
    const state = useCompiledServerList(adapter);
    const metadata = shared.useServerMetadataSession();
    return createElement('ServerListView', { state, metadata });
  }
  const current = () =>
    view!.container.queryAll(node => node.type === 'ServerListView')[0].props as {
      state: ReturnType<typeof shared.useServerList>;
      metadata: ReturnType<typeof shared.useServerMetadataSession>;
    };
  await act(async () =>
    view!.render(
      <shared.ServerMetadataSessionProvider adapter={adapter}>
        <ListHarness />
      </shared.ServerMetadataSessionProvider>,
    ),
  );
  expect(current().state.data[0].name).toBe(baseline.name);
  await act(async () =>
    current().metadata.coordinator!.observe({
      ...baseline,
      name: 'Live renamed',
      settingsVersion: '8',
    }),
  );
  expect(current().state.data[0].name).toBe('Live renamed');
  await act(async () =>
    serverRetirement.retireServer(detail.id, serverRetirement.serverSessionKey()),
  );
  expect(list).toHaveBeenCalledTimes(2);
  expect(current().state.data).toEqual([]);
  await act(async () =>
    current().metadata.coordinator!.observe({
      ...baseline,
      name: 'Late metadata',
      settingsVersion: '9',
    }),
  );
  expect(current().state.data).toEqual([]);
});
