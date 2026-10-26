import { beforeEach, expect, it, vi } from 'vitest';
import { shareServerMetrics } from './mobileServerMetricsExport';
import { AppState } from 'react-native';

const native = vi.hoisted(() => {
  const entries = new Map<
    string,
    { directory: boolean; modified: number; contents?: string }
  >();
  class Directory {
    uri: string;
    constructor(...parts: (string | Directory)[]) {
      this.uri = parts.map(p => (typeof p === 'string' ? p : p.uri)).join('/');
    }
    get exists() {
      return entries.has(this.uri);
    }
    create() {
      if (!entries.has(this.uri))
        entries.set(this.uri, { directory: true, modified: Date.now() });
    }
    info() {
      return { modificationTime: entries.get(this.uri)?.modified };
    }
    list() {
      return [...entries]
        .filter(
          ([key]) =>
            key.startsWith(this.uri + '/') &&
            !key.slice(this.uri.length + 1).includes('/'),
        )
        .map(([key, value]) => (value.directory ? new Directory(key) : new File(key)));
    }
    delete() {
      for (const key of entries.keys())
        if (key === this.uri || key.startsWith(this.uri + '/')) entries.delete(key);
    }
  }
  class File {
    uri: string;
    constructor(directory: string | Directory, name?: string) {
      this.uri =
        (typeof directory === 'string' ? directory : directory.uri) +
        (name ? '/' + name : '');
    }
    create() {
      entries.set(this.uri, { directory: false, modified: Date.now() });
    }
    write(contents: string) {
      entries.get(this.uri)!.contents = contents;
    }
  }
  return { entries, Directory, File, available: vi.fn(), share: vi.fn(), uuid: vi.fn() };
});
vi.mock('expo-file-system', () => ({
  Directory: native.Directory,
  File: native.File,
  Paths: { cache: new native.Directory('file:///cache') },
}));
vi.mock('expo-crypto', () => ({ randomUUID: native.uuid }));
vi.mock('expo-sharing', () => ({
  isAvailableAsync: native.available,
  shareAsync: native.share,
}));
const csv = {
  filename: 'metrics.csv',
  contents: '\uFEFFcount\r\n0\r\n',
  mimeType: 'text/csv;charset=utf-8' as const,
};
const context = () => ({
  signal: new AbortController().signal,
  beginHandoff: vi.fn(() => true),
});
beforeEach(() => {
  Object.assign(AppState, { currentState: 'active' });
  native.entries.clear();
  native.available.mockReset().mockResolvedValue(true);
  native.share.mockReset().mockResolvedValue(undefined);
  native.uuid.mockReset().mockReturnValue('export-id');
});

it('checks current OS foreground state after asynchronous native preparation', async () => {
  let ready!: (available: boolean) => void;
  native.available.mockImplementation(
    () =>
      new Promise<boolean>(resolve => {
        ready = resolve;
      }),
  );
  const handoff = context();
  const pending = shareServerMetrics(csv, handoff);
  Object.assign(AppState, { currentState: 'background' });
  ready(true);
  await pending;
  expect(handoff.beginHandoff).not.toHaveBeenCalled();
  expect(native.share).not.toHaveBeenCalled();
  expect(native.entries.size).toBe(0);
});
it('shares actual CSV bytes with the correct MIME type and retains the attachment after dismissal', async () => {
  const handoff = context();
  await shareServerMetrics(csv, handoff);
  const uri = 'file:///cache/server-metrics-exports/export-id/metrics.csv';
  expect(native.share).toHaveBeenCalledWith(uri, {
    mimeType: 'text/csv',
    dialogTitle: 'Compartir métricas',
  });
  expect(native.entries.get(uri)?.contents).toBe(csv.contents);
  expect(handoff.beginHandoff).toHaveBeenCalledOnce();
});
it('prunes only expired owned exports and leaves recent files available to recipients', async () => {
  const root = 'file:///cache/server-metrics-exports';
  native.entries.set(root + '/old', { directory: true, modified: Date.now() - 86400001 });
  native.entries.set(root + '/old/data.csv', { directory: false, modified: 1 });
  native.entries.set(root + '/recent', { directory: true, modified: Date.now() - 60000 });
  native.entries.set('file:///cache/unrelated', { directory: true, modified: 1 });
  await shareServerMetrics(csv, context());
  expect(native.entries.has(root + '/old')).toBe(false);
  expect(native.entries.has(root + '/recent')).toBe(true);
  expect(native.entries.has('file:///cache/unrelated')).toBe(true);
});
it('removes pre-dispatch files when scope is retired and creates none after cancellation', async () => {
  const handoff = context();
  handoff.beginHandoff.mockReturnValue(false);
  await shareServerMetrics(csv, handoff);
  expect([...native.entries.keys()]).toEqual(['file:///cache/server-metrics-exports']);
  expect(native.share).not.toHaveBeenCalled();
  const controller = new AbortController();
  controller.abort();
  await shareServerMetrics(csv, { signal: controller.signal, beginHandoff: () => true });
  expect(native.share).not.toHaveBeenCalled();
});
it('fails safely when native sharing is unavailable and releases admission for a retry', async () => {
  native.available.mockResolvedValue(false);
  await expect(shareServerMetrics(csv, context())).rejects.toThrow();
  expect(native.entries.size).toBe(0);
  native.available.mockResolvedValue(true);
  await shareServerMetrics(csv, context());
  expect(native.share).toHaveBeenCalledOnce();
});
it('keeps one handoff across cancellation/background and blocks another screen from replacing its file', async () => {
  let finish!: () => void;
  native.share.mockImplementation(
    () =>
      new Promise<void>(resolve => {
        finish = resolve;
      }),
  );
  const controller = new AbortController();
  const pending = shareServerMetrics(csv, {
    signal: controller.signal,
    beginHandoff: () => true,
  });
  await vi.waitFor(() => expect(native.share).toHaveBeenCalledOnce());
  controller.abort();
  await expect(shareServerMetrics(csv, context())).rejects.toThrow('already pending');
  expect(
    native.entries.get('file:///cache/server-metrics-exports/export-id/metrics.csv')
      ?.contents,
  ).toBe(csv.contents);
  finish();
  await pending;
});
