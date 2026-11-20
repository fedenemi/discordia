import {
  useLiveHistoryRefresh,
  useNotificationHistory,
  useNotificationSession,
  type NotificationHistoryItem,
} from '@discordia/shared';
import { useEffect, useState } from 'react';

import { useServices } from '../../app/SignedIn';
import { Modal } from '../../design/overlays';
import { Button, Segmented, Skeleton } from '../../design/primitives';
import type { SocialServices } from '../../platform/services';
import { fullTime } from '../messages/timeline';
import {
  ActivitySection,
  BlockedSection,
  ProfileSection,
  PushSection,
  SecuritySection,
} from './SettingsSections';
import './social.css';

type Tab = 'profile' | 'activity' | 'security' | 'blocked' | 'push';

const TABS: readonly { value: Tab; label: string }[] = [
  { value: 'profile', label: 'Perfil' },
  { value: 'activity', label: 'Estado' },
  { value: 'security', label: 'Seguridad' },
  { value: 'blocked', label: 'Bloqueos' },
  { value: 'push', label: 'Avisos' },
];

type DialogProps = { social: SocialServices; onClose: () => void };

/**
 * User settings. Each tab mounts only while selected, so sensitive material
 * (two-factor provisioning data, recovery codes) is dropped when the user
 * leaves the tab or closes the dialog.
 */
export function SettingsDialog({ social, onClose }: DialogProps) {
  const [tab, setTab] = useState<Tab>('profile');
  return (
    <Modal title="Tu cuenta" onClose={onClose}>
      <Segmented label="Sección" value={tab} options={TABS} onChange={setTab} />
      <div className="settings__body">
        {tab === 'profile' ? <ProfileSection social={social} /> : null}
        {tab === 'activity' ? <ActivitySection social={social} /> : null}
        {tab === 'security' ? <SecuritySection social={social} /> : null}
        {tab === 'blocked' ? <BlockedSection /> : null}
        {tab === 'push' ? <PushSection social={social} /> : null}
      </div>
    </Modal>
  );
}

/** Display names for the authors of direct-message notifications. */
function useAuthorNames(items: readonly NotificationHistoryItem[]) {
  const { profileNames } = useServices();
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const ids = [
    ...new Set(
      items.flatMap((item) => (item.kind === 'direct' ? [item.authorId] : [])),
    ),
  ];
  const key = ids.sort().join(',');
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    profileNames(key.split(','), controller.signal)
      .then(setNames)
      .catch(() => undefined);
    return () => controller.abort();
  }, [key, profileNames]);
  return names;
}

export type NotificationTarget =
  | { kind: 'channel'; serverId: string; channelId: string }
  | { kind: 'direct'; userId: string; name: string };

type CentreProps = DialogProps & {
  /** Server names by id, to describe where a mention happened. */
  serverNames: ReadonlyMap<string, string>;
  onOpen: (target: NotificationTarget) => void;
};

/**
 * Mentions and direct messages from the last 30 days, newest first. Choosing
 * one goes to its channel or conversation; access is checked again there, so a
 * stale entry can never show something the user may no longer see.
 */
export function NotificationCentre(props: CentreProps) {
  const { social, onClose } = props;
  const history = useNotificationHistory(social.history);
  // The list follows its live event; there is no refresh control.
  useLiveHistoryRefresh(history);
  const session = useNotificationSession();
  const names = useAuthorNames(history.items);
  const quiet =
    !history.loading && !history.error && history.items.length === 0;

  return (
    <Modal title="Notificaciones" onClose={onClose}>
      <div className="ui-modal__actions">
        <Button
          variant="ghost"
          busy={session.markingAll}
          onClick={() => void session.markAll()}
        >
          Marcar todo como leído
        </Button>
      </div>
      {history.error ? (
        <p className="ui-modal__error" role="alert">
          {history.error}{' '}
          <button
            type="button"
            className="auth__link"
            onClick={history.refresh}
          >
            Reintentar
          </button>
        </p>
      ) : null}
      {history.loading && history.items.length === 0 ? (
        <Skeleton width="70%" />
      ) : null}
      {quiet ? (
        <p className="ui-modal__hint">No tenés notificaciones recientes.</p>
      ) : null}
      <HistoryList {...props} items={history.items} names={names} />
      {history.hasMore ? (
        <Button
          variant="ghost"
          busy={history.loading}
          onClick={history.loadMore}
        >
          Ver más
        </Button>
      ) : null}
    </Modal>
  );
}

type HistoryListProps = CentreProps & {
  items: readonly NotificationHistoryItem[];
  names: ReadonlyMap<string, string>;
};

function HistoryList(props: HistoryListProps) {
  const { items, names, serverNames } = props;
  const describe = (item: NotificationHistoryItem) =>
    item.kind === 'mention'
      ? `Te mencionaron en ${serverNames.get(item.serverId) ?? 'un servidor'}`
      : `Mensaje directo de ${names.get(item.authorId) ?? 'un usuario'}`;
  const target = (item: NotificationHistoryItem): NotificationTarget =>
    item.kind === 'mention'
      ? { kind: 'channel', serverId: item.serverId, channelId: item.channelId }
      : {
          kind: 'direct',
          userId: item.authorId,
          name: names.get(item.authorId) ?? 'Usuario',
        };
  return (
    <ul className="notifications">
      {items.map((item) => (
        <li key={`${item.kind}-${item.id}`}>
          <button
            type="button"
            onClick={() => {
              props.onClose();
              props.onOpen(target(item));
            }}
          >
            <strong>{describe(item)}</strong>
            <small>{fullTime(item.createdAt)}</small>
          </button>
        </li>
      ))}
    </ul>
  );
}
