import { useLiveRefresh } from '../live/LiveGatewayProvider';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type { ServersAdapter } from './servers';
import {
  ForbiddenWordsError,
  trimForbiddenWord,
  validateForbiddenWord,
  validateForbiddenWords,
  type ForbiddenWords,
  type ForbiddenWordsAdapter,
} from './forbiddenWords';

type View = Readonly<{
  baseline?: ForbiddenWords;
  current?: ForbiddenWords;
  draft: readonly string[];
  loading: boolean;
  pending: boolean;
  requiresReview: boolean;
  uncertain: boolean;
  acknowledged?: ForbiddenWords;
  error: string;
  inputError: string;
  accessLost: boolean;
}>;
const initial = (): View => ({
  baseline: undefined,
  current: undefined,
  acknowledged: undefined,
  draft: [],
  loading: false,
  pending: false,
  requiresReview: false,
  uncertain: false,
  error: '',
  inputError: '',
  accessLost: false,
});
function identity() {
  const session = getActiveSession();
  return session
    ? `${session.identity.userId}/${session.identity.sessionId}`
    : '';
}
function sameWords(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((word) => b.includes(word));
}
function dirty(view: View) {
  return !!view.baseline && !sameWords(view.draft, view.baseline.words);
}

/**
 * Shared owner for both presentations. Hidden sections keep their draft, while
 * reentry reads the authoritative list. Callers pass foreground/section activity;
 * no platform listeners or polling are installed here. Logical login changes
 * replace the owner, so rotating access tokens do not retire a valid draft.
 */
export function useForbiddenWords(
  serverId: string,
  adapter: ServersAdapter,
  canManage = false,
  active = true,
) {
  const login = useSyncExternalStore(subscribeToSession, identity, identity);
  const editor = useMemo(
    () => new ForbiddenWordsEditor(serverId, adapter.forbiddenWords),
    [serverId, adapter.forbiddenWords, login],
  );
  const view = useSyncExternalStore(
    editor.subscribe,
    editor.snapshot,
    editor.snapshot,
  );
  // An unsaved draft is never replaced; its save reports the version conflict.
  useLiveRefresh(
    ['server.forbidden_words.changed'],
    () => {
      if (!dirty(view)) void editor.refresh();
    },
    serverId,
  );
  useEffect(() => {
    editor.mount();
    return () => editor.dispose();
  }, [editor]);
  useEffect(() => editor.capability(canManage), [editor, canManage]);
  useEffect(() => editor.activity(active), [editor, active]);
  const available = !!login && canManage && !!adapter.forbiddenWords;
  return {
    ...(available ? view : initial()),
    available: available && !view.accessLost,
    dirty: available && dirty(view),
    saveDisabled:
      !available ||
      view.accessLost ||
      !active ||
      !dirty(view) ||
      view.pending ||
      view.loading ||
      view.requiresReview,
    addWord: editor.addWord,
    removeWord: editor.removeWord,
    save: editor.save,
    refresh: editor.refresh,
    useCurrent: editor.useCurrent,
    saveDraftOverCurrent: editor.saveDraftOverCurrent,
  };
}

/**
 * A version belongs to a captured complete list. Conflict and unknown commit
 * outcomes require a fresh read and explicit replacement consent; reading equal
 * values cannot establish that our PUT succeeded. No method silently rebases a
 * draft or repeats a mutation. Generation guards reject superseded reads and
 * all late results from a retired login, permission or server scope.
 */
class ForbiddenWordsEditor {
  private view = initial();
  private listeners = new Set<() => void>();
  private login = identity();
  private mounted = false;
  private allowed = false;
  private active = false;
  private generation = 0;
  private request?: AbortController;
  constructor(
    private serverId: string,
    private adapter?: ForbiddenWordsAdapter,
  ) {}
  snapshot = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(patch: Partial<View>) {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  private usable() {
    return (
      this.mounted &&
      this.allowed &&
      !!this.login &&
      this.login === identity() &&
      !!this.adapter
    );
  }
  private invalidate() {
    this.generation++;
    this.request?.abort();
    this.request = undefined;
  }
  mount() {
    this.mounted = true;
  }
  dispose() {
    this.mounted = false;
    this.invalidate();
    // StrictMode may mount this owner again after cleanup of a dispatched write.
    this.update({
      loading: false,
      pending: false,
      ...(this.view.pending
        ? { uncertain: true, requiresReview: true, current: undefined }
        : {}),
    });
  }
  capability(allowed: boolean) {
    this.allowed = allowed;
    if (!allowed) {
      this.invalidate();
      this.update(initial());
    } else if (this.active) void this.refresh();
  }
  activity(active: boolean) {
    const entering = active && !this.active;
    this.active = active;
    if (!active && this.view.loading) {
      this.invalidate();
      this.update({ loading: false });
    }
    if (entering) void this.refresh();
  }
  addWord = (raw: string) => {
    if (
      !this.usable() ||
      !this.active ||
      this.view.pending ||
      !this.view.baseline
    )
      return false;
    const word = trimForbiddenWord(raw).normalize('NFC');
    const error =
      validateForbiddenWord(raw) ||
      (this.view.draft.length >= 500
        ? 'La lista admite hasta 500 palabras.'
        : '') ||
      (this.view.draft.includes(word)
        ? 'Esta palabra ya está en la lista.'
        : '');
    if (error) {
      this.update({ inputError: error });
      return false;
    }
    this.update({
      draft: [...this.view.draft, word],
      inputError: '',
      error: '',
    });
    return true;
  };
  removeWord = (word: string) => {
    if (
      !this.usable() ||
      !this.active ||
      this.view.pending ||
      !this.view.baseline
    )
      return;
    this.update({
      draft: this.view.draft.filter((item) => item !== word),
      inputError: '',
      error: '',
    });
  };
  private failure(error: unknown, mutation: boolean) {
    const safe =
      error instanceof ForbiddenWordsError
        ? error
        : new ForbiddenWordsError(mutation ? 'uncertain' : 'temporary');
    if (safe.code === 'denied' || safe.code === 'unavailable') {
      this.allowed = false;
      this.update({ ...initial(), accessLost: true, error: safe.message });
    } else {
      this.update({
        error: safe.message,
        ...(mutation && ['conflict', 'uncertain'].includes(safe.code)
          ? {
              requiresReview: true,
              uncertain: safe.code === 'uncertain',
              current: undefined,
            }
          : {}),
      });
    }
    return safe;
  }
  refresh = async () => {
    if (!this.usable() || !this.active || this.view.pending) return;
    this.invalidate();
    const generation = this.generation;
    const controller = new AbortController();
    this.request = controller;
    this.update({
      loading: true,
      error: '',
      ...(this.view.requiresReview ? { current: undefined } : {}),
    });
    try {
      const result = await this.adapter!.read(this.serverId, controller.signal);
      if (!this.usable() || generation !== this.generation) return;
      this.acceptRead(result);
    } catch (error) {
      if (this.usable() && generation === this.generation)
        this.failure(error, false);
    } finally {
      if (this.mounted && generation === this.generation)
        this.update({ loading: false });
    }
  };
  private acceptRead(result: ForbiddenWords) {
    const previous = this.view.current ?? this.view.baseline;
    if (previous && BigInt(result.version) < BigInt(previous.version)) {
      this.update({ error: new ForbiddenWordsError('temporary').message });
      return;
    }
    if (
      this.view.requiresReview ||
      (dirty(this.view) && result.version !== this.view.baseline?.version)
    ) {
      this.update({ current: result, requiresReview: true });
    } else if (!dirty(this.view)) {
      this.update({
        baseline: result,
        current: result,
        draft: [...result.words],
      });
    } else this.update({ current: result });
  }
  useCurrent = () => {
    const current = this.view.current;
    if (
      !this.usable() ||
      !this.active ||
      this.view.pending ||
      this.view.loading ||
      !current
    )
      return;
    this.update({
      baseline: current,
      draft: [...current.words],
      requiresReview: false,
      uncertain: false,
      error: '',
      inputError: '',
    });
  };
  save = async () => {
    if (!this.view.requiresReview && dirty(this.view))
      await this.replace(this.view.baseline);
  };
  /** Calling this method is explicit consent to replace the last displayed current list. */
  saveDraftOverCurrent = async () => {
    if (this.view.requiresReview && this.view.current)
      await this.replace(this.view.current);
  };
  private async replace(baseline?: ForbiddenWords) {
    if (
      !this.usable() ||
      !this.active ||
      this.view.pending ||
      this.view.loading ||
      !baseline
    )
      return;
    const invalid = validateForbiddenWords(this.view.draft);
    if (invalid) {
      this.update({ inputError: invalid });
      return;
    }
    this.invalidate();
    const generation = this.generation;
    const controller = new AbortController();
    this.request = controller;
    const words = [...this.view.draft];
    this.update({ pending: true, error: '', inputError: '' });
    try {
      const result = await this.adapter!.replace(
        this.serverId,
        { words, version: baseline.version },
        controller.signal,
      );
      if (!this.usable() || generation !== this.generation) return;
      this.update({
        baseline: result,
        current: result,
        draft: [...result.words],
        acknowledged: result,
        requiresReview: false,
        uncertain: false,
      });
    } catch (error) {
      if (!this.usable() || generation !== this.generation) return;
      const failure = this.failure(error, true);
      this.update({ pending: false });
      if (failure.code === 'conflict' || failure.code === 'uncertain')
        await this.refresh();
    } finally {
      if (this.mounted && generation === this.generation)
        this.update({ pending: false });
    }
  }
}
