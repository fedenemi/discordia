import { StrictMode, createElement, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  deferred,
  session,
  serverId,
  otherServerId,
} from '../notifications/unreadLive.test-support';
import { mockServersAdapter } from './mockServersAdapter';
import { ForbiddenWordsError, type ForbiddenWords } from './forbiddenWords';
import { useForbiddenWords } from './useForbiddenWords';
const list = (version = '1', words = ['sol']): ForbiddenWords => ({
  serverId,
  version,
  words,
});
function fixture(strict = false) {
  const read = vi.fn().mockResolvedValue(list());
  const replace = vi.fn().mockResolvedValue(list('2', ['luna', 'sol']));
  const adapter = { ...mockServersAdapter, forbiddenWords: { read, replace } };
  const wrapper = ({ children }: PropsWithChildren) =>
    strict ? createElement(StrictMode, {}, children) : children;
  const hook = renderHook(
    ({ id, allowed, active }) =>
      useForbiddenWords(id, adapter, allowed, active),
    { initialProps: { id: serverId, allowed: true, active: true }, wrapper },
  );
  return { ...hook, read, replace, adapter };
}
async function ready(h: ReturnType<typeof fixture>) {
  await waitFor(() => expect(h.result.current.baseline).toBeDefined());
}
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
it('loads in StrictMode and saves only explicit changes, adopting the canonical response', async () => {
  const h = fixture(true);
  await ready(h);
  await act(() => h.result.current.save());
  expect(h.replace).not.toHaveBeenCalled();
  act(() => h.result.current.addWord(' luna '));
  expect(h.result.current.draft).toEqual(['sol', 'luna']);
  act(() => h.result.current.addWord('luna'));
  expect(h.result.current.inputError).toBeTruthy();
  const pending = deferred<ForbiddenWords>();
  h.replace.mockReturnValue(pending.promise);
  act(() => {
    void h.result.current.save();
    void h.result.current.save();
  });
  act(() => h.result.current.removeWord('sol'));
  expect(h.replace).toHaveBeenCalledOnce();
  await act(async () => pending.resolve(list('2', ['luna', 'sol'])));
  expect(h.result.current).toMatchObject({
    dirty: false,
    pending: false,
    acknowledged: { version: '2' },
  });
});
it('validates entries, supports removing all words and detects reverted drafts', async () => {
  const h = fixture();
  await ready(h);
  act(() => h.result.current.addWord('two words'));
  expect(h.result.current.inputError).toBeTruthy();
  act(() => h.result.current.removeWord('sol'));
  expect(h.result.current.draft).toEqual([]);
  act(() => h.result.current.addWord('sol'));
  expect(h.result.current.saveDisabled).toBe(true);
  act(() => h.result.current.removeWord('sol'));
  h.replace.mockResolvedValue(list('2', []));
  await act(() => h.result.current.save());
  expect(h.replace).toHaveBeenCalledWith(
    serverId,
    { words: [], version: '1' },
    expect.any(AbortSignal),
  );
});
it('preserves drafts on successive conflicts and requires explicit consent against the latest read', async () => {
  const h = fixture();
  await ready(h);
  act(() => h.result.current.addWord('luna'));
  h.read.mockResolvedValue(list('2', ['mar']));
  h.replace.mockRejectedValueOnce(new ForbiddenWordsError('conflict'));
  await act(() => h.result.current.save());
  expect(h.result.current).toMatchObject({
    requiresReview: true,
    draft: ['sol', 'luna'],
    baseline: { version: '1' },
    current: { version: '2', words: ['mar'] },
  });
  await act(() => h.result.current.save());
  expect(h.replace).toHaveBeenCalledOnce();
  h.read.mockResolvedValue(list('3', ['tierra']));
  h.replace.mockRejectedValueOnce(new ForbiddenWordsError('conflict'));
  await act(() => h.result.current.saveDraftOverCurrent());
  expect(h.replace.mock.calls[1][1].version).toBe('2');
  expect(h.result.current.current?.version).toBe('3');
  act(() => h.result.current.useCurrent());
  expect(h.result.current).toMatchObject({
    draft: ['tierra'],
    requiresReview: false,
    dirty: false,
  });
});
it('reconciles an uncertain write by read, without manufacturing acknowledgement or automatic replay', async () => {
  const h = fixture();
  await ready(h);
  act(() => h.result.current.addWord('luna'));
  h.replace.mockRejectedValueOnce(new ForbiddenWordsError('uncertain'));
  h.read.mockResolvedValue(list('2', ['sol', 'luna']));
  await act(() => h.result.current.save());
  expect(h.result.current).toMatchObject({
    uncertain: true,
    requiresReview: true,
    pending: false,
  });
  expect(h.result.current.acknowledged).toBeUndefined();
  expect(h.replace).toHaveBeenCalledOnce();
  await act(() => h.result.current.saveDraftOverCurrent());
  expect(h.replace.mock.calls[1][1].version).toBe('2');
  expect(h.result.current.acknowledged?.version).toBe('2');
});
it('blocks comparison actions after failed recovery and retains the draft for another read', async () => {
  const h = fixture();
  await ready(h);
  act(() => h.result.current.addWord('luna'));
  h.replace.mockRejectedValue(new ForbiddenWordsError('uncertain'));
  h.read.mockRejectedValue(new ForbiddenWordsError('temporary'));
  await act(() => h.result.current.save());
  await act(() => h.result.current.saveDraftOverCurrent());
  act(() => h.result.current.useCurrent());
  expect(h.replace).toHaveBeenCalledOnce();
  expect(h.result.current.draft).toEqual(['sol', 'luna']);
  expect(h.result.current.current).toBeUndefined();
  h.read.mockResolvedValue(list('3', ['mar']));
  await act(() => h.result.current.refresh());
  expect(h.result.current.current?.version).toBe('3');
});
it('preserves drafts across hidden presentation and compares a newer list on reentry', async () => {
  const h = fixture();
  await ready(h);
  act(() => h.result.current.addWord('luna'));
  h.rerender({ id: serverId, allowed: true, active: false });
  expect(h.result.current.draft).toEqual(['sol', 'luna']);
  h.read.mockResolvedValue(list('2', ['mar']));
  h.rerender({ id: serverId, allowed: true, active: true });
  await waitFor(() => expect(h.result.current.requiresReview).toBe(true));
  expect(h.result.current.draft).toEqual(['sol', 'luna']);
});
it.each(['denied', 'unavailable'] as const)(
  'withdraws data after %s and blocks retained callbacks',
  async (code) => {
    const h = fixture();
    await ready(h);
    const add = h.result.current.addWord;
    h.read.mockRejectedValue(new ForbiddenWordsError(code));
    await act(() => h.result.current.refresh());
    act(() => add('luna'));
    expect(h.result.current).toMatchObject({
      available: false,
      draft: [],
      baseline: undefined,
      saveDisabled: true,
    });
  },
);
it('ignores late writes after permission loss, navigation and logout; token renewal retains the draft', async () => {
  const h = fixture();
  await ready(h);
  act(() => h.result.current.addWord('luna'));
  act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
  expect(h.result.current.draft).toEqual(['sol', 'luna']);
  const late = deferred<ForbiddenWords>();
  h.replace.mockReturnValue(late.promise);
  act(() => {
    void h.result.current.save();
  });
  const signal = h.replace.mock.calls[0][2] as AbortSignal;
  h.rerender({ id: serverId, allowed: false, active: true });
  expect(signal.aborted).toBe(true);
  await act(async () => late.resolve(list('2', ['luna'])));
  expect(h.result.current.draft).toEqual([]);
  h.read.mockResolvedValue({ ...list(), serverId: otherServerId });
  h.rerender({ id: otherServerId, allowed: true, active: true });
  await ready(h);
  expect(h.result.current.baseline?.serverId).toBe(otherServerId);
  const add = h.result.current.addWord;
  act(() => clearActiveSession());
  act(() => add('luna'));
  expect(h.result.current.available).toBe(false);
  expect(h.result.current.draft).toEqual([]);
});
it('ignores a superseded read and blocks editing before the initial snapshot', async () => {
  const h = fixture();
  await ready(h);
  const old = deferred<ForbiddenWords>();
  h.read.mockReturnValueOnce(old.promise);
  act(() => {
    void h.result.current.refresh();
  });
  h.read.mockResolvedValue(list('3', ['mar']));
  await act(() => h.result.current.refresh());
  await act(async () => old.resolve(list('2', ['luna'])));
  expect(h.result.current.draft).toEqual(['mar']);
  h.read.mockReturnValue(new Promise(() => {}));
  h.rerender({ id: otherServerId, allowed: true, active: true });
  act(() => h.result.current.addWord('luna'));
  expect(h.result.current.draft).toEqual([]);
});
it('does not call absent capabilities or read without permission', async () => {
  const h = renderHook(() =>
    useForbiddenWords(serverId, mockServersAdapter, true),
  );
  expect(h.result.current.available).toBe(false);
  await act(() => h.result.current.refresh());
  const f = fixture();
  await ready(f);
  f.rerender({ id: serverId, allowed: false, active: true });
  f.read.mockClear();
  await act(() => f.result.current.refresh());
  expect(f.read).not.toHaveBeenCalled();
});
