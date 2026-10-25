import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { subscribeToSession } from '../auth/activeSession';
import { activeSessionKey, safeRoleError } from './roleHookSupport';
import { RoleError } from './roles';
import {
  CHANNEL_OVERRIDE_PERMISSIONS,
  channelOverrideChoices,
  channelOverrideReplacement,
  inheritedChannelChoices,
  isChannelOverrideRevision,
  type ChannelOverrideChoices,
  type ChannelOverridePermission,
  type ChannelPermissionChoice,
  type ChannelRoleOverrides,
  type ChannelRoleOverridesAdapter,
  type ChannelRoleOverrideScope,
} from './channelRoleOverrides';

type View = Readonly<{
  baseline?: ChannelRoleOverrides;
  choices: ChannelOverrideChoices;
  loading: boolean;
  saving: boolean;
  requiresReload: boolean;
  accessDenied: boolean;
  error?: RoleError;
  refreshError?: RoleError;
  saved?: ChannelRoleOverrides;
  reloaded?: ChannelRoleOverrides;
}>;
type Options = Readonly<{
  serverId: string;
  channelId: string | null;
  roleId: string | null;
  adapter: ChannelRoleOverridesAdapter;
  onSaved?: (value: ChannelRoleOverrides) => void | Promise<void>;
}>;
const initialView = (): View => ({
  choices: inheritedChannelChoices(),
  loading: false,
  saving: false,
  requiresReload: false,
  accessDenied: false,
});
const noSession = () => null;

function dirty(view: View): boolean {
  if (!view.baseline) return false;
  const baseline = channelOverrideChoices(view.baseline);
  return CHANNEL_OVERRIDE_PERMISSIONS.some(
    (key) => baseline[key] !== view.choices[key],
  );
}

/** One editor belongs to one server/channel/role and logical login. Renewing an
 * access token preserves it; changing the login or target hides the old state
 * immediately and retires its requests. The owner should remain mounted when
 * presentation is merely hidden, so closing a dialog cannot erase uncertainty.
 */
export function useChannelRoleOverrides(options: Options) {
  const key = useSyncExternalStore(
    subscribeToSession,
    activeSessionKey,
    noSession,
  );
  const callback = useRef(options.onSaved);
  callback.current = options.onSaved;
  const { serverId, channelId, roleId, adapter } = options;
  const [observation, observe] = useState<{ owner?: Editor; view: View }>({
    view: initialView(),
  });
  const owner = useMemo(() => {
    const scope =
      channelId && roleId ? { serverId, channelId, roleId } : undefined;
    const editor = new Editor(
      scope,
      adapter,
      key,
      (view) => observe({ owner: editor, view }),
      (value) => callback.current?.(value),
    );
    return editor;
  }, [serverId, channelId, roleId, adapter, key]);
  useEffect(() => {
    owner.mount();
    return () => owner.dispose();
  }, [owner]);
  const view = observation.owner === owner ? observation.view : initialView();
  return editorPresentation(owner, view);
}

function editorPresentation(owner: Editor, view: View) {
  return {
    ...view,
    dirty: dirty(view),
    canSave:
      Boolean(view.baseline) &&
      dirty(view) &&
      !view.loading &&
      !view.saving &&
      !view.requiresReload &&
      !view.accessDenied,
    setPermission: owner.setPermission,
    discardChanges: owner.discardChanges,
    inheritAll: owner.inheritAll,
    save: owner.save,
    reload: owner.reload,
    useReloaded: owner.useReloaded,
  };
}

/** A single in-flight operation prevents an earlier read from being mistaken
 * for recovery after a write. Cancellation ends local ownership, not a remote
 * transaction. Recovery keeps the draft until a newly started read is reviewed.
 */
class Editor {
  private view = initialView();
  private disposed = true;
  private operation?: AbortController;
  private revisionFloor = 0n;
  constructor(
    private scope: ChannelRoleOverrideScope | undefined,
    private adapter: ChannelRoleOverridesAdapter,
    private sessionKey: string | null,
    private publish: (view: View) => void,
    private onSaved: (value: ChannelRoleOverrides) => void | Promise<void>,
  ) {}

  mount() {
    this.disposed = false;
    void this.reload();
  }
  dispose() {
    this.disposed = true;
    this.operation?.abort();
    this.operation = undefined;
  }
  private current(controller?: AbortController) {
    return (
      !this.disposed &&
      this.sessionKey === activeSessionKey() &&
      (!controller || this.operation === controller)
    );
  }
  private update(patch: Partial<View>) {
    this.view = { ...this.view, ...patch };
    if (this.current()) this.publish(this.view);
  }
  private begin(kind: 'loading' | 'saving'): AbortController | undefined {
    if (!this.current() || !this.scope || this.operation) return;
    if (!this.sessionKey) {
      this.update({
        error: new RoleError('session_expired'),
        accessDenied: true,
      });
      return;
    }
    const controller = new AbortController();
    this.operation = controller;
    this.update({ [kind]: true, error: undefined, reloaded: undefined });
    return controller;
  }
  private finish(controller: AbortController) {
    if (!this.current(controller)) return;
    this.operation = undefined;
    this.update({ loading: false, saving: false });
  }

  setPermission = (
    permission: ChannelOverridePermission,
    choice: ChannelPermissionChoice,
  ) => {
    if (
      !this.current() ||
      !this.view.baseline ||
      this.operation ||
      !CHANNEL_OVERRIDE_PERMISSIONS.includes(permission) ||
      !['inherit', 'allow', 'deny'].includes(choice)
    )
      return;
    this.update({ choices: { ...this.view.choices, [permission]: choice } });
  };
  discardChanges = () => {
    if (this.current() && this.view.baseline && !this.operation)
      this.update({ choices: channelOverrideChoices(this.view.baseline) });
  };
  inheritAll = () => {
    if (this.current() && this.view.baseline && !this.operation)
      this.update({ choices: inheritedChannelChoices() });
  };

  /** A lower revision cannot replace a newer acknowledgement or recovery read. */
  private validate(value: ChannelRoleOverrides) {
    if (
      !this.scope ||
      value.serverId !== this.scope.serverId ||
      value.channelId !== this.scope.channelId ||
      value.roleId !== this.scope.roleId ||
      !isChannelOverrideRevision(value.version) ||
      !isChannelOverrideRevision(value.accessVersion) ||
      BigInt(value.version) < this.revisionFloor
    )
      throw new RoleError('unexpected_response');
    this.revisionFloor = BigInt(value.version);
  }

  reload = async (): Promise<void> => {
    const controller = this.begin('loading');
    if (!controller || !this.scope) return;
    try {
      const value = await this.adapter.read(this.scope, controller.signal);
      if (!this.current(controller)) return;
      this.validate(value);
      this.observeRead(value);
    } catch (error) {
      if (this.current(controller)) this.failure(error, false);
    } finally {
      this.finish(controller);
    }
  };

  private observeRead(value: ChannelRoleOverrides) {
    if (this.view.requiresReload || dirty(this.view)) {
      this.update({
        reloaded: value,
        requiresReload: true,
        accessDenied: false,
      });
    } else {
      this.update({
        baseline: value,
        choices: channelOverrideChoices(value),
        accessDenied: false,
        refreshError: undefined,
      });
    }
  }

  /** Adopting a fresh read intentionally replaces the draft. Discarding local
   * edits alone never clears a conflict or uncertain-write fence.
   */
  useReloaded = () => {
    const value = this.view.reloaded;
    if (!this.current() || this.operation || !value) return;
    this.update({
      baseline: value,
      choices: channelOverrideChoices(value),
      reloaded: undefined,
      requiresReload: false,
      error: undefined,
      refreshError: undefined,
    });
  };

  save = async (): Promise<void> => {
    if (
      !this.view.baseline ||
      !dirty(this.view) ||
      this.view.requiresReload ||
      this.view.accessDenied
    )
      return;
    const controller = this.begin('saving');
    if (!controller || !this.scope) return;
    const input = channelOverrideReplacement(
      this.view.choices,
      this.view.baseline.version,
    );
    try {
      const value = await this.adapter.replace(
        this.scope,
        input,
        controller.signal,
      );
      if (!this.current(controller)) return;
      this.validate(value);
      this.update({
        baseline: value,
        choices: channelOverrideChoices(value),
        saved: value,
        refreshError: undefined,
      });
      await this.notifySaved(value, controller);
    } catch (error) {
      if (this.current(controller)) this.failure(error, true);
    } finally {
      this.finish(controller);
    }
  };

  /** Navigation-refresh failure cannot undo an acknowledged save or resend it. */
  private async notifySaved(
    value: ChannelRoleOverrides,
    controller: AbortController,
  ) {
    try {
      await this.onSaved(value);
    } catch {
      if (this.current(controller))
        this.update({ refreshError: new RoleError('network_error') });
    }
  }

  private failure(failure: unknown, mutation: boolean) {
    let error = safeRoleError(
      failure,
      mutation ? 'update_uncertain' : 'network_error',
    );
    if (mutation && error.code === 'unexpected_response')
      error = new RoleError('update_uncertain');
    if (['session_expired', 'forbidden', 'unavailable'].includes(error.code)) {
      this.update({
        ...initialView(),
        baseline: undefined,
        saved: undefined,
        reloaded: undefined,
        refreshError: undefined,
        error,
        accessDenied: true,
      });
      return;
    }
    const requiresReload =
      this.view.requiresReload ||
      ['version_conflict', 'conflict', 'update_uncertain'].includes(error.code);
    this.update({ error, requiresReload, reloaded: undefined });
  }
}
