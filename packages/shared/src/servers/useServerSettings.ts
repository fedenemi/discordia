import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type { ServersAdapter, ServerIconUpload } from './servers';
import {
  normalizeSettingsName,
  ServerSettingsError,
  validateSettingsName,
  type ServerImageOperation,
  type ServerSettings,
  type ServerSettingsInput,
} from './settings';
import { validateServerIcon } from './servers';
import {
  useServerMetadataSession,
  useServerMetadataScopes,
} from './serverMetadataSession';
import type {
  ServerMetadataCoordinator,
  MetadataObservation,
} from './serverMetadataCoordinator';

type ImageField = 'icon' | 'banner';
type Draft = Readonly<{
  name: string;
  icon: ServerImageOperation;
  banner: ServerImageOperation;
}>;
type EditorView = Readonly<{
  baseline?: ServerSettings;
  requiredVersion?: string;
  draft: Draft;
  errors: Readonly<Partial<Record<'name' | ImageField, string>>>;
  loading: boolean;
  pending: boolean;
  canManage: boolean;
  conflict: boolean;
  uncertain: boolean;
  requiresReload: boolean;
  acknowledged?: ServerSettings;
  error: string;
}>;
const cleanDraft = (name = ''): Draft => ({
  name,
  icon: { action: 'keep' },
  banner: { action: 'keep' },
});
const initial = (): EditorView => ({
  baseline: undefined,
  requiredVersion: undefined,
  acknowledged: undefined,
  draft: cleanDraft(),
  errors: {},
  loading: false,
  pending: false,
  canManage: false,
  conflict: false,
  uncertain: false,
  requiresReload: false,
  error: '',
});
function sessionIdentity() {
  const s = getActiveSession();
  return s ? `${s.identity.userId}/${s.identity.sessionId}` : '';
}
function dirty(view: EditorView) {
  return (
    !!view.baseline &&
    (normalizeSettingsName(view.draft.name) !== view.baseline.name ||
      view.draft.icon.action !== 'keep' ||
      view.draft.banner.action !== 'keep' ||
      Object.values(view.errors).some(Boolean))
  );
}
function canSave(view: EditorView) {
  return (
    view.canManage &&
    !!view.baseline &&
    BigInt(view.baseline.settingsVersion) >=
      BigInt(view.requiredVersion ?? '0') &&
    dirty(view) &&
    !view.pending &&
    !view.loading &&
    !view.requiresReload &&
    !Object.values(view.errors).some(Boolean)
  );
}

/** The UI owns resources; this hook owns captured saves, revision conflicts and explicit recovery. */
export function useServerSettings(
  serverId: string,
  adapter: ServersAdapter,
  canManage = false,
) {
  useServerMetadataScopes([serverId]);
  const identity = useSyncExternalStore(
    subscribeToSession,
    sessionIdentity,
    sessionIdentity,
  );
  const { coordinator, observations } = useServerMetadataSession();
  const editor = useMemo(
    () => new SettingsEditor(serverId, adapter, coordinator),
    [serverId, adapter, coordinator, identity],
  );
  const view = useSyncExternalStore(
    editor.subscribe,
    editor.getSnapshot,
    editor.getSnapshot,
  );
  useEffect(() => {
    editor.mount();
    return () => editor.dispose();
  }, [editor]);
  useEffect(() => editor.capability(canManage), [editor, canManage]);
  useEffect(
    () => editor.observation(observations[serverId]),
    [editor, observations, serverId],
  );
  return {
    ...view,
    refreshError: observations[serverId]?.error ?? '',
    refreshStale: observations[serverId]?.stale === true,
    dirty: dirty(view),
    saveDisabled: !canSave(view),
    setName: editor.setName,
    setImage: editor.setImage,
    rejectImage: editor.rejectImage,
    discardImage: editor.discardImage,
    cancel: editor.cancel,
    reload: editor.reload,
    reconcile: editor.reconcile,
    save: editor.save,
  };
}

/**
 * Draft baselines never advance behind the person's back. An unknown PATCH result
 * is reconciled by reads, followed by explicit reload; matching values cannot
 * establish command attribution. Logical session IDs, not rotating tokens, fence callbacks.
 */
class SettingsEditor {
  private view = initial();
  private listeners = new Set<() => void>();
  private generation = 0;
  private session = sessionIdentity();
  private mounted = false;
  private reading?: AbortController;
  private saving?: AbortController;
  private unsubscribe?: () => void;
  private newest?: ServerSettings;
  constructor(
    private id: string,
    private adapter: ServersAdapter,
    private metadata?: ServerMetadataCoordinator,
  ) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.view;
  private update(patch: Partial<EditorView>) {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  mount() {
    this.mounted = true;
    this.unsubscribe = subscribeToSession(this.changedSession);
    if (this.view.canManage && !this.view.baseline && !this.view.requiresReload)
      void this.read(true);
  }
  dispose() {
    this.mounted = false;
    this.generation++;
    this.reading?.abort();
    this.saving?.abort();
    this.unsubscribe?.();
    this.update({
      loading: false,
      pending: false,
      ...(this.view.pending ? { uncertain: true, requiresReload: true } : {}),
    });
  }
  private changedSession = () => {
    const next = sessionIdentity();
    if (next === this.session) return;
    this.session = next;
    this.generation++;
    this.reading?.abort();
    this.saving?.abort();
    this.newest = undefined;
    this.update(initial());
  };
  capability(allowed: boolean) {
    if (this.view.canManage === allowed) return;
    if (!allowed) {
      this.generation++;
      this.reading?.abort();
      this.saving?.abort();
      this.newest = undefined;
      this.update(initial());
      return;
    }
    this.update({ canManage: !!this.adapter.settings });
    if (this.view.canManage) void this.read(true);
  }
  observation(observation?: MetadataObservation) {
    if (!observation) return;
    const { data: value, unavailable, canManage } = observation;
    if (unavailable || canManage === false) {
      this.capability(false);
      return;
    }
    if (!this.view.canManage) return;
    const requiredVersion =
      observation.requiredVersion ?? value?.settingsVersion;
    if (
      requiredVersion &&
      BigInt(requiredVersion) > BigInt(this.view.requiredVersion ?? '0')
    )
      this.update({ requiredVersion });
    if (value) this.newest = value;
    if (
      !this.view.baseline ||
      BigInt(this.view.requiredVersion ?? '0') <=
        BigInt(this.view.baseline.settingsVersion)
    )
      return;
    if (dirty(this.view) || this.view.pending || this.view.requiresReload)
      this.update({ conflict: true, requiresReload: true });
    else if (value && this.caughtUp(value)) this.adopt(value);
  }
  private caughtUp(value: ServerSettings) {
    return (
      BigInt(value.settingsVersion) >=
        BigInt(this.view.requiredVersion ?? '0') &&
      BigInt(value.settingsVersion) >=
        BigInt(this.newest?.settingsVersion ?? '0')
    );
  }
  private adopt(value: ServerSettings) {
    this.newest = value;
    this.update({
      baseline: value,
      draft: cleanDraft(value.name),
      errors: {},
      conflict: false,
      uncertain: false,
      requiresReload: false,
      error: '',
    });
  }
  private editable() {
    return (
      this.mounted &&
      this.view.canManage &&
      !this.view.pending &&
      !this.view.loading &&
      !this.view.requiresReload
    );
  }
  setName = (name: string) => {
    if (this.editable())
      this.update({
        draft: { ...this.view.draft, name },
        errors: { ...this.view.errors, name: validateSettingsName(name) },
      });
  };
  setImage = (field: ImageField, upload?: ServerIconUpload) => {
    if (!this.editable()) return;
    const error = upload && validateServerIcon(upload);
    if (error) {
      this.rejectImage(field, error);
      return;
    }
    this.update({
      draft: {
        ...this.view.draft,
        [field]: upload ? { action: 'replace', upload } : { action: 'remove' },
      },
      errors: { ...this.view.errors, [field]: undefined },
    });
  };
  rejectImage = (field: ImageField, message: string) => {
    if (this.editable())
      this.update({ errors: { ...this.view.errors, [field]: message } });
  };
  discardImage = (field: ImageField) => {
    if (this.editable())
      this.update({
        draft: { ...this.view.draft, [field]: { action: 'keep' } },
        errors: { ...this.view.errors, [field]: undefined },
      });
  };
  cancel = () => {
    if (this.view.pending) {
      this.saving?.abort();
      this.update({ uncertain: true, requiresReload: true });
      return;
    }
    if (this.view.requiresReload) return;
    if (this.view.baseline) this.adopt(this.view.baseline);
  };
  reload = () => this.read(true);
  reconcile = () => this.read(false);
  private current(generation: number) {
    return (
      this.mounted &&
      generation === this.generation &&
      this.session === sessionIdentity()
    );
  }
  private async read(replace: boolean) {
    if (
      !this.view.canManage ||
      !this.adapter.settings ||
      this.view.pending ||
      this.view.loading
    )
      return;
    const generation = this.generation;
    const controller = new AbortController();
    this.reading = controller;
    this.update({ loading: true, error: '' });
    try {
      const value = await this.adapter.settings.readSettings(
        this.id,
        controller.signal,
      );
      if (!this.current(generation)) return;
      this.metadata?.observe(value);
      if (!this.caughtUp(value)) {
        this.update({
          requiresReload: true,
          conflict: true,
          error:
            'La lectura todavía no incluye la última actualización. Volvé a consultar.',
        });
        return;
      }
      if (replace) this.adopt(value);
      else {
        this.newest = value;
        this.update({
          requiresReload: true,
          error: 'Estado consultado. Recargá para iniciar una nueva edición.',
        });
      }
    } catch (error) {
      if (this.current(generation)) this.failure(error, false);
    } finally {
      if (this.current(generation)) this.update({ loading: false });
    }
  }
  /** Capture one validated command against the original edit baseline before dispatch. */
  private captureSave(): ServerSettingsInput | undefined {
    if (
      !this.editable() ||
      !this.view.baseline ||
      !canSave(this.view) ||
      !this.adapter.settings
    )
      return;
    const nameError = validateSettingsName(this.view.draft.name);
    if (nameError) {
      this.update({ errors: { ...this.view.errors, name: nameError } });
      return;
    }
    const baseline = this.view.baseline;
    const draft = this.view.draft;
    return {
      settingsVersion: baseline.settingsVersion,
      ...(normalizeSettingsName(draft.name) !== baseline.name
        ? { name: draft.name }
        : {}),
      icon: draft.icon,
      banner: draft.banner,
    };
  }
  save = async () => {
    const input = this.captureSave();
    if (!input || !this.adapter.settings) return;
    const generation = this.generation;
    const controller = new AbortController();
    this.saving = controller;
    this.update({ pending: true, error: '', acknowledged: undefined });
    try {
      const result = await this.adapter.settings.updateSettings(
        this.id,
        input,
        controller.signal,
      );
      if (!this.current(generation)) return;
      const latest =
        this.newest &&
        BigInt(this.newest.settingsVersion) > BigInt(result.settingsVersion)
          ? this.newest
          : result;
      this.adopt(latest);
      this.update({ acknowledged: result });
      this.metadata?.observe(result);
      this.metadata?.retry(this.id);
    } catch (error) {
      if (this.current(generation)) this.failure(error, true);
    } finally {
      if (this.current(generation)) {
        this.saving = undefined;
        this.update({ pending: false });
      }
    }
  };
  private failure(error: unknown, mutation: boolean) {
    const code =
      error instanceof ServerSettingsError
        ? error.code
        : mutation
          ? 'uncertain'
          : 'temporary';
    if (code === 'denied' || code === 'unavailable') {
      this.capability(false);
      if (code === 'unavailable') this.metadata?.withdraw(this.id);
      this.update({ error: new ServerSettingsError(code).message });
      return;
    }
    this.update({
      error: new ServerSettingsError(code).message,
      ...(code === 'conflict' ? { conflict: true, requiresReload: true } : {}),
      ...(code === 'uncertain'
        ? { uncertain: true, requiresReload: true }
        : {}),
    });
  }
}
