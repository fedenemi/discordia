import {
  useChannelAuthorNames,
  useServerMessageSearch,
  type MessageSearchItem,
  type ServerDetail,
} from '@discordia/shared';
import type { FormEvent } from 'react';

import { useServices } from '../../app/SignedIn';
import { Button, Field } from '../../design/primitives';
import { fullTime } from './timeline';

type ResultsProps = {
  server: ServerDetail;
  items: readonly MessageSearchItem[];
  onOpen: (channelId: string) => void;
};

function Results({ server, items, onOpen }: ResultsProps) {
  const { profileNames } = useServices();
  // The author-name hook only needs ids, so search hits can stand in for messages.
  const names = useChannelAuthorNames(
    server.id,
    'search',
    items.map((item) => ({ ...item, clientMessageId: item.id, own: false })),
    profileNames,
  );
  const channelName = (id: string) =>
    server.channels.find((channel) => channel.id === id)?.name ?? 'canal';
  return (
    <ul className="search__results">
      {items.map((item) => (
        <li key={item.id}>
          <button type="button" onClick={() => onOpen(item.channelId)}>
            <span className="search__meta">
              <strong>{names.get(item.authorId) ?? 'Usuario'}</strong> en #
              {channelName(item.channelId)} · {fullTime(item.createdAt)}
            </span>
            <span className="search__text">{item.content}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

type Search = ReturnType<typeof useServerMessageSearch>;

function Notices({ search }: { search: Search }) {
  if (search.error) {
    return (
      <p className="search__notice" role="alert">
        {search.error.message}{' '}
        <button
          type="button"
          className="auth__link"
          onClick={() => void search.retry()}
        >
          Reintentar
        </button>
      </p>
    );
  }
  return search.loaded && search.items.length === 0 ? (
    <p className="search__notice">No encontramos mensajes.</p>
  ) : null;
}

export type SearchPanelProps = {
  server: ServerDetail;
  /** Opens the channel a result belongs to. */
  onOpen: (channelId: string) => void;
};

/**
 * Search the server's messages by text. Results only include channels the
 * user can read, and they are cleared if that access changes; choosing one
 * opens its channel.
 */
export function SearchPanel({ server, onOpen }: SearchPanelProps) {
  const { searchMessages } = useServices();
  // The visibility key retires results when the readable channels change.
  const visibility = server.channels.map((channel) => channel.id).join(',');
  const search = useServerMessageSearch(server.id, searchMessages, visibility);

  function submit(event: FormEvent) {
    event.preventDefault();
    void search.search();
  }

  return (
    <div className="search">
      <form onSubmit={submit} role="search">
        <Field
          label="Buscar en el servidor"
          value={search.text}
          onChange={(event) => search.setText(event.target.value)}
          maxLength={200}
          autoFocus
        />
        <Button type="submit" busy={search.loading}>
          Buscar
        </Button>
      </form>
      <Notices search={search} />
      <Results server={server} items={search.items} onOpen={onOpen} />
      {search.cursor ? (
        <Button
          variant="ghost"
          busy={search.loadingMore}
          onClick={() => void search.loadMore()}
        >
          Ver más resultados
        </Button>
      ) : null}
    </div>
  );
}
