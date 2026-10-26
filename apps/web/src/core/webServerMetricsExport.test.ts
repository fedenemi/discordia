import { afterEach, expect, it, vi } from 'vitest';
import { downloadServerMetrics } from './webServerMetricsExport';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it('downloads a CSV attachment and releases its URL after the browser consumes the click', async () => {
  vi.useFakeTimers();
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:metrics');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
  let link!: Pick<HTMLAnchorElement, 'download' | 'href'>;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    link = { download: this.download, href: this.href };
  });
  const file = {
    filename: 'metrics.csv',
    contents: '\uFEFFa,b\r\n0,1\r\n',
    mimeType: 'text/csv;charset=utf-8' as const,
  };
  await downloadServerMetrics(file, {
    signal: new AbortController().signal,
    beginHandoff: () => true,
  });
  expect(link.download).toBe(file.filename);
  expect(link.href).toBe('blob:metrics');
  expect(document.querySelector('a[download]')).toBeNull();
  expect(createObjectURL.mock.calls[0][0]).toBeInstanceOf(Blob);
  const blob = createObjectURL.mock.calls[0][0] as Blob;
  expect(blob.type).toBe(file.mimeType);
  expect(blob.size).toBe(new TextEncoder().encode(file.contents).length);
  expect(revokeObjectURL).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:metrics');
});
it('does not allocate a file URL after cancellation or a refused handoff', async () => {
  const createObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL });
  const controller = new AbortController();
  controller.abort();
  const csv = {
    filename: 'metrics.csv',
    contents: '',
    mimeType: 'text/csv;charset=utf-8' as const,
  };
  await downloadServerMetrics(csv, {
    signal: controller.signal,
    beginHandoff: () => true,
  });
  await downloadServerMetrics(csv, {
    signal: new AbortController().signal,
    beginHandoff: () => false,
  });
  expect(createObjectURL).not.toHaveBeenCalled();
});

it('checks current browser visibility before a deferred React cleanup runs', async () => {
  const createObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL });
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const beginHandoff = vi.fn(() => true);
  await downloadServerMetrics(
    {
      filename: 'metrics.csv',
      contents: '',
      mimeType: 'text/csv;charset=utf-8',
    },
    {
      signal: new AbortController().signal,
      beginHandoff,
    },
  );
  expect(beginHandoff).not.toHaveBeenCalled();
  expect(createObjectURL).not.toHaveBeenCalled();
});
