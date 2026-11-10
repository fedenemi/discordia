import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { clearActiveSession } from '../auth/activeSession';
import { DirectSession } from './session';
import { DirectError, type DirectHistoryPage } from './protocol';
import {
  conversation,
  deferred,
  fixture,
  id,
  login,
  peer,
  row,
  summary,
} from './fixtures.test-support';
let owners: DirectSession[] = [];
const recipient = { userId: peer, name: 'Ana' };
function setup() {
  const f = fixture();
  const owner = new DirectSession(f.adapter, f.names, () => id(99));
  owners.push(owner);
  owner.mount();
  owner.start();
  return { ...f, owner, view: () => owner.getSnapshot() };
}
async function connected(f: ReturnType<typeof setup>) {
  f.listener().ready();
  await waitFor(() => expect(f.view().connection).toBe('connected'));
}
beforeEach(() => login());
afterEach(() => {
  owners.forEach((owner) => owner.dispose());
  owners = [];
  clearActiveSession();
  vi.useRealTimers();
});
describe('private session owner', () => {
  it('starts reads only after readiness and resolves names without selecting a channel', async () => {
    const f = setup();
    expect(f.adapter.list).not.toHaveBeenCalled();
    await connected(f);
    expect(f.view().conversations).toEqual([
      { id: conversation, recipient: { ...recipient, avatarUrl: null } },
    ]);
    expect(f.adapter.history).not.toHaveBeenCalled();
    f.owner.select(recipient);
    await waitFor(() => expect(f.view().messages).toHaveLength(1));
    expect(f.view().messages[0].content).toBe('Hello');
  });
  it('keeps a new recipient provisional until its first confirmed send; ACK and event give one row', async () => {
    const f = setup();
    let created = false;
    vi.mocked(f.adapter.list).mockImplementation(async () => ({
      items: created ? [summary()] : [],
      next_cursor: null,
    }));
    vi.mocked(f.adapter.withRecipient).mockImplementation(async () =>
      created ? summary() : null,
    );
    await connected(f);
    f.owner.select(recipient);
    await waitFor(() => expect(f.view().loadingHistory).toBe(false));
    expect(f.view().conversations).toEqual([]);
    const pending = deferred<ReturnType<typeof row>>();
    f.command.mockReturnValueOnce(pending.promise);
    f.view().setDraft('Original');
    f.view().send();
    expect(f.view().pending).toBe(true);
    expect(f.view().conversations).toEqual([]);
    created = true;
    const saved = { ...row(), client_message_id: id(99), content: 'Original' };
    f.listener().row(saved);
    pending.resolve(saved);
    await waitFor(() => expect(f.view().conversations).toHaveLength(1));
    expect(f.view().messages).toHaveLength(1);
    expect(f.view().draft).toBe('');
  });
  it('retains a per-recipient draft and blocks self-send', async () => {
    const f = setup();
    await connected(f);
    f.owner.select(recipient);
    f.view().setDraft('one');
    f.owner.select({ userId: id(8), name: 'Other' });
    f.view().setDraft('two');
    f.owner.select(recipient);
    expect(f.view().draft).toBe('one');
    f.owner.select({ userId: id(1), name: 'Me' });
    expect(f.view().selected?.userId).toBe(peer);
  });
  it('preserves cached avatarUrl when selecting a recipient without avatarUrl', async () => {
    const f = setup();
    await connected(f);
    f.owner.select({
      ...recipient,
      avatarUrl: 'https://cdn.example/avatar.png',
    });
    expect(f.view().selected?.avatarUrl).toBe('https://cdn.example/avatar.png');
    f.owner.select({ userId: recipient.userId, name: recipient.name });
    expect(f.view().selected?.avatarUrl).toBe('https://cdn.example/avatar.png');
  });
  it('buffers events during initial recovery and keeps the largest revision', async () => {
    const f = setup();
    const list = deferred<{
      items: ReturnType<typeof summary>[];
      next_cursor: null;
    }>();
    vi.mocked(f.adapter.list).mockReturnValueOnce(list.promise);
    f.owner.select(recipient);
    f.listener().ready();
    f.listener().row({ ...row('1', 2), content: 'new' });
    list.resolve({ items: [summary()], next_cursor: null });
    await waitFor(() => expect(f.view().connection).toBe('connected'));
    expect(f.view().messages).toHaveLength(1);
    expect(f.view().messages[0].content).toBe('new');
    f.listener().row(row());
    expect(f.view().messages[0].content).toBe('new');
  });
  it('pages history within its original through despite new live arrivals', async () => {
    const f = setup();
    await connected(f);
    vi.mocked(f.adapter.history).mockResolvedValueOnce({
      items: [row()],
      has_more: true,
      next_cursor: '1',
      through: '3',
    });
    f.owner.select(recipient);
    await waitFor(() => expect(f.view().hasMoreHistory).toBe(true));
    f.listener().row(row('2'));
    vi.mocked(f.adapter.history).mockResolvedValueOnce({
      items: [row('2'), row('3')],
      has_more: false,
      next_cursor: null,
      through: '3',
    });
    f.view().loadMoreHistory();
    await waitFor(() => expect(f.view().hasMoreHistory).toBe(false));
    expect(f.adapter.history).toHaveBeenLastCalledWith(
      conversation,
      expect.any(AbortSignal),
      '1',
      '3',
    );
    expect(f.view().messages).toHaveLength(3);
  });
  it('rereads loaded rows after reconnect to detect edits and tombstones', async () => {
    const f = setup();
    await connected(f);
    f.owner.select(recipient);
    await waitFor(() => expect(f.view().messages).toHaveLength(1));
    f.owner.suspend();
    expect(f.close).toHaveBeenCalled();
    vi.mocked(f.adapter.history).mockResolvedValue({
      items: [
        { ...row('1', 3), content: null, deleted_at: '2026-11-03T12:03:00Z' },
      ],
      has_more: false,
      next_cursor: null,
      through: '1',
    });
    f.owner.resume();
    await connected(f);
    expect(f.view().messages[0]).toMatchObject({
      deleted: true,
      content: 'Mensaje eliminado',
    });
    f.listener().row(row());
    expect(f.view().messages[0].deleted).toBe(true);
  });
  it('recovers creation gaps and server recovery controls in serialized pages', async () => {
    const f = setup();
    await connected(f);
    f.owner.select(recipient);
    await waitFor(() => expect(f.view().messages).toHaveLength(1));
    vi.mocked(f.adapter.history)
      .mockResolvedValueOnce({
        items: [row(), row('2')],
        has_more: true,
        next_cursor: '2',
        through: '3',
      })
      .mockResolvedValueOnce({
        items: [row('3')],
        has_more: false,
        next_cursor: null,
        through: '3',
      });
    f.listener().row(row('3'));
    await waitFor(() => expect(f.view().messages).toHaveLength(3));
    await waitFor(() => expect(f.view().connection).toBe('connected'));
    expect(f.adapter.history).toHaveBeenLastCalledWith(
      conversation,
      expect.any(AbortSignal),
      '2',
      '3',
    );
    const before = vi.mocked(f.adapter.list).mock.calls.length;
    f.listener().recovery(conversation);
    await waitFor(() =>
      expect(f.adapter.list).toHaveBeenCalledTimes(before + 1),
    );
  });
  it('retries uncertain sends with the original recipient, content and attempt ID after reconciliation', async () => {
    const f = setup();
    await connected(f);
    f.owner.select(recipient);
    await waitFor(() => expect(f.view().messages).toHaveLength(1));
    f.command.mockRejectedValueOnce(new DirectError('uncertain'));
    f.view().setDraft('Original');
    f.view().send();
    await waitFor(() => expect(f.view().uncertain).toBe(true));
    const original = f.command.mock.calls[0][0];
    f.view().setDraft('New draft');
    f.owner.suspend();
    f.owner.resume();
    await connected(f);
    expect(f.view().uncertain).toBe(true);
    f.command.mockImplementationOnce(async (command) => ({
      ...row('2'),
      client_message_id:
        command.type === 'dm.send.v1' ? command.client_message_id : id(99),
      content: 'Original',
    }));
    f.view().retry();
    await waitFor(() => expect(f.view().pending).toBe(false));
    expect(f.command).toHaveBeenLastCalledWith(original);
    expect(f.view().draft).toBe('New draft');
    expect(f.view().uncertain).toBe(false);
    expect(f.view().messages).toHaveLength(2);
  });
  it('finds a persisted uncertain send in recovery without resending it', async () => {
    const f = setup();
    await connected(f);
    f.owner.select(recipient);
    await waitFor(() => expect(f.view().messages).toHaveLength(1));
    f.command.mockRejectedValueOnce(new DirectError('uncertain'));
    f.view().setDraft('Original');
    f.view().send();
    await waitFor(() => expect(f.view().uncertain).toBe(true));
    vi.mocked(f.adapter.history).mockResolvedValue({
      items: [
        row(),
        { ...row('2'), client_message_id: id(99), content: 'Original' },
      ],
      has_more: false,
      next_cursor: null,
      through: '2',
    });
    f.owner.suspend();
    f.owner.resume();
    await connected(f);
    expect(f.view().uncertain).toBe(false);
    expect(f.view().draft).toBe('');
    expect(f.command).toHaveBeenCalledOnce();
  });
  it('blocks another edit until uncertain edit has been reread', async () => {
    const f = setup();
    await connected(f);
    f.owner.select(recipient);
    await waitFor(() => expect(f.view().messages).toHaveLength(1));
    f.command.mockRejectedValueOnce(new DirectError('uncertain'));
    f.view().edit(row().id, 'Edit');
    await waitFor(() => expect(f.view().uncertain).toBe(true));
    f.view().edit(row().id, 'Another');
    expect(f.command).toHaveBeenCalledOnce();
    f.view().retry();
    await waitFor(() => expect(f.view().uncertain).toBe(false));
    f.view().edit(row().id, 'Another');
    await waitFor(() => expect(f.command).toHaveBeenCalledTimes(2));
  });
  it('keeps history and the draft after a neutral contact denial, then permits a later send', async () => {
    const f = setup();
    await connected(f);
    f.owner.select(recipient);
    await waitFor(() => expect(f.view().messages).toHaveLength(1));
    f.listener().error(new DirectError('delivery_unavailable'));
    expect(f.view().messages).toHaveLength(1);
    expect(f.view().error).toContain('guardado');
    f.command.mockRejectedValueOnce(new DirectError('not_found'));
    f.view().setDraft('Draft');
    f.view().send();
    await waitFor(() => expect(f.view().pending).toBe(false));
    expect(f.view().messages).toHaveLength(1);
    expect(f.view().draft).toBe('Draft');
    expect(f.view().uncertain).toBe(false);
    expect(f.view().error).toContain('contacto privado no está disponible');
    expect(f.view().error).not.toContain('bloque');
    f.command.mockResolvedValueOnce({
      ...row('2'),
      client_message_id: id(99),
      content: 'Draft',
    });
    f.view().send();
    await waitFor(() => expect(f.view().pending).toBe(false));
    expect(f.view().messages).toHaveLength(2);
    expect(f.view().draft).toBe('');
  });
  it('does not apply delayed reads or commands after logout or login replacement', async () => {
    const f = setup();
    await connected(f);
    const page = deferred<DirectHistoryPage>();
    vi.mocked(f.adapter.history).mockReturnValueOnce(page.promise);
    f.owner.select(recipient);
    await waitFor(() => expect(f.adapter.history).toHaveBeenCalled());
    login(id(66));
    page.resolve({
      items: [row()],
      has_more: false,
      next_cursor: null,
      through: '1',
    });
    await Promise.resolve();
    f.owner.dispose();
    expect(f.view().messages).toEqual([]);
    expect(f.view().conversations).toEqual([]);
    expect(f.view().draft).toBe('');
    f.listener().row(row());
    expect(f.view().messages).toEqual([]);
  });
  it('does not reconnect while suspended and retries transient disconnect automatically', async () => {
    vi.useFakeTimers();
    const f = setup();
    f.listener().closed();
    expect(f.view().connection).toBe('disconnected');
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.adapter.connect).toHaveBeenCalledTimes(2);
    f.owner.suspend();
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.adapter.connect).toHaveBeenCalledTimes(2);
  });
});
it('flushes events received while profile enrichment is pending', async () => {
  const f = setup();
  const names = deferred<Awaited<ReturnType<typeof f.names>>>();
  f.names.mockReturnValueOnce(names.promise);
  f.owner.select(recipient);
  f.listener().ready();
  await waitFor(() => expect(f.names).toHaveBeenCalled());
  f.listener().row({ ...row('1', 2), content: 'Arrived during enrichment' });
  names.resolve(new Map());
  await waitFor(() => expect(f.view().connection).toBe('connected'));
  expect(f.view().messages[0].content).toBe('Arrived during enrichment');
});
it('does not let a pre-recovery history page restore an obsolete pagination boundary', async () => {
  const f = setup();
  await connected(f);
  vi.mocked(f.adapter.history).mockResolvedValueOnce({
    items: [row()],
    has_more: true,
    next_cursor: '1',
    through: '2',
  });
  f.owner.select(recipient);
  await waitFor(() => expect(f.view().hasMoreHistory).toBe(true));
  const oldPage = deferred<DirectHistoryPage>();
  vi.mocked(f.adapter.history)
    .mockReturnValueOnce(oldPage.promise)
    .mockResolvedValueOnce({
      items: [row(), row('2'), row('3')],
      has_more: false,
      next_cursor: null,
      through: '3',
    });
  f.view().loadMoreHistory();
  f.listener().recovery(conversation);
  await waitFor(() => expect(f.view().connection).toBe('connected'));
  oldPage.resolve({
    items: [row('2')],
    has_more: true,
    next_cursor: '2',
    through: '2',
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(f.view().hasMoreHistory).toBe(false);
  expect(f.view().messages).toHaveLength(3);
});
it('does not lose a confirmed command when backgrounding precedes promise continuation', async () => {
  const f = setup();
  await connected(f);
  f.owner.select(recipient);
  await waitFor(() => expect(f.view().messages).toHaveLength(1));
  const pending = deferred<ReturnType<typeof row>>();
  f.command.mockReturnValueOnce(pending.promise);
  f.view().setDraft('Confirmed');
  f.view().send();
  pending.resolve({
    ...row('2'),
    content: 'Confirmed',
    client_message_id: id(99),
  });
  f.owner.suspend();
  await waitFor(() => expect(f.view().pending).toBe(false));
  expect(f.view().draft).toBe('');
  expect(f.view().messages).toHaveLength(2);
});
it('recovers an unselected conversation named only by a recovery control', async () => {
  const f = setup();
  await connected(f);
  expect(f.adapter.history).not.toHaveBeenCalled();
  f.listener().recovery(conversation);
  await waitFor(() => expect(f.adapter.history).toHaveBeenCalled());
  await waitFor(() => expect(f.view().connection).toBe('connected'));
  expect(f.view().selected).toBeNull();
  f.owner.select(recipient);
  expect(f.view().messages).toHaveLength(1);
});
