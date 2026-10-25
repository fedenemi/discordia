import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { AppState } from 'react-native';
import type { ServerMetricsDelivery } from '@discordia/shared';

// Expo permits one outgoing native chooser per process. Retain that admission
// across screen/session replacement, including its ordinary AppState transition.
let sharing = false;

/** Prune only our own expired export directories, never an active native handoff.
 * Cache eviction can happen earlier; no timer or background job is promised. */
function exportDirectory() {
  const root = new Directory(Paths.cache, 'server-metrics-exports');
  root.create({ intermediates: true, idempotent: true });
  for (const entry of root.list()) {
    if (!(entry instanceof Directory)) continue;
    const modified = entry.info().modificationTime;
    if (typeof modified === 'number' && modified < Date.now() - 86400000) entry.delete();
  }
  const directory = new Directory(root, randomUUID());
  directory.create();
  return directory;
}

/** Share a real CSV attachment, retaining its bytes for the receiving application.
 * A chooser result cannot prove copying or delivery. Keep dispatched files in
 * private cache until OS eviction or a later export prunes them after 24 hours;
 * pre-dispatch cancellation/failure removes its file immediately. */
export const shareServerMetrics: ServerMetricsDelivery = async (csv, context) => {
  if (sharing) throw new Error('A native share is already pending');
  sharing = true;
  let directory: Directory | undefined;
  let dispatched = false;
  try {
    if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing unavailable');
    // The OS can background us before React commits its visibility update.
    if (context.signal.aborted || AppState.currentState !== 'active') return;
    directory = exportDirectory();
    const file = new File(directory, csv.filename);
    file.create();
    file.write(csv.contents);
    if (!context.beginHandoff()) return;
    dispatched = true;
    await Sharing.shareAsync(file.uri, {
      mimeType: 'text/csv',
      dialogTitle: 'Compartir métricas',
    });
  } finally {
    sharing = false;
    if (!dispatched && directory?.exists) directory.delete();
  }
};
