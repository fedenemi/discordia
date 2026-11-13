import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  createGatewayProfileNamesReader,
  getSessionState,
  subscribeToSession,
  type NotificationHistoryItem,
} from '@discordia/shared';
import { loadWebConfig } from '../../core/config';
import { createWebServersAdapter } from '../../core/webServersAdapter';

/** Resolve only the current page through existing authorized owner reads. Names
 * never grant navigation access. Retire every completion and rendered label on
 * page/login replacement; failed or inaccessible origins keep a neutral label.
 */
export function useNotificationOrigins(
  items: readonly NotificationHistoryItem[],
) {
  const { session } = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  const login = session
    ? `${session.identity.userId}:${session.identity.sessionId}`
    : '';
  const page = JSON.stringify(items);
  const key = `${login}:${page}`;
  const sources = useMemo(() => {
    const { apiBaseUrl } = loadWebConfig();
    return {
      servers: createWebServersAdapter(apiBaseUrl),
      names: createGatewayProfileNamesReader(apiBaseUrl),
    };
  }, []);
  const [stored, setStored] = useState({
    key: '',
    labels: new Map<string, string>(),
  });
  useEffect(() => {
    if (!login) return;
    const controller = new AbortController();
    const rows = JSON.parse(page) as NotificationHistoryItem[];
    void resolveOrigins(rows, sources, controller.signal).then((labels) => {
      if (!controller.signal.aborted) setStored({ key, labels });
    });
    return () => controller.abort();
  }, [login, page, key, sources]);
  return stored.key === key ? stored.labels : new Map<string, string>();
}

async function resolveOrigins(
  items: readonly NotificationHistoryItem[],
  sources: {
    servers: ReturnType<typeof createWebServersAdapter>;
    names: ReturnType<typeof createGatewayProfileNamesReader>;
  },
  signal: AbortSignal,
) {
  const labels = new Map<string, string>();
  const direct = items.filter((item) => item.kind === 'direct');
  const names = await sources
    .names([...new Set(direct.map((item) => item.authorId))], signal)
    .catch(() => new Map<string, string>());
  for (const item of direct)
    labels.set(
      `direct:${item.id}`,
      names.get(item.authorId) ?? 'Usuario no disponible',
    );
  const mentions = items.filter((item) => item.kind === 'mention');
  await Promise.all(
    [...new Set(mentions.map((item) => item.serverId))].map(async (id) => {
      const server = await sources.servers.open(id, signal).catch(() => null);
      for (const item of mentions.filter((row) => row.serverId === id)) {
        const channel = server?.channels.find(
          (row) => row.id === item.channelId,
        );
        labels.set(
          `mention:${item.id}`,
          server && channel
            ? `${server.name} · #${channel.name}`
            : 'Servidor o canal no disponible',
        );
      }
    }),
  );
  return labels;
}
