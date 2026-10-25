import type { ServerMetricsDelivery } from '@discordia/shared';

/** Dispatch a local download without uploading metrics or retaining their bytes.
 * Revoke on the next task so the browser can consume the clicked download URL. */
export const downloadServerMetrics: ServerMetricsDelivery = async (
  file,
  context,
) => {
  if (
    context.signal.aborted ||
    document.visibilityState !== 'visible' ||
    !context.beginHandoff()
  )
    return;
  const url = URL.createObjectURL(
    new Blob([file.contents], { type: file.mimeType }),
  );
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = file.filename;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }
};
