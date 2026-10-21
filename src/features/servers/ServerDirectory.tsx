import { useState, type FormEvent } from 'react';

import { ApiError } from '../../lib/api/http';
import { type ServerSummary } from './servers';
import { ServerDeletion } from './ServerDeletion';
import { useServerDirectory } from './useServerDirectory';
import './servers.css';

function SearchForm({ search }: { search: (q: string) => void }) {
  const [draft, setDraft] = useState('');
  function submit(event: FormEvent) {
    event.preventDefault();
    search(draft);
  }
  return (
    <form className="server-search" onSubmit={submit}>
      <label htmlFor="server-prefix">Name starts with</label>
      <div className="server-search-controls">
        <input
          id="server-prefix"
          maxLength={100}
          value={draft}
          onChange={event => setDraft(event.target.value)}
        />
        <button type="submit">Search</button>
      </div>
      <p className="description">Case-insensitive. Leave empty to show all servers.</p>
    </form>
  );
}

type TableProps = {
  servers: ServerSummary[];
  onSelect: (server: ServerSummary) => void;
  selected: boolean;
};

function ServerTable({ servers, onSelect, selected }: TableProps) {
  return (
    <div className="server-table-scroll">
      <table className="server-table">
        <caption>Current memberships, including the owner. Dates shown in UTC.</caption>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Members</th>
            <th scope="col">Created (UTC)</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {servers.map(server => (
            <ServerRow
              key={server.id}
              server={server}
              onSelect={onSelect}
              selected={selected}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ServerRow({
  server,
  onSelect,
  selected,
}: Omit<TableProps, 'servers'> & { server: ServerSummary }) {
  return (
    <tr>
      <td>
        {server.name}
        <small>{server.id}</small>
      </td>
      <td>{server.memberCount}</td>
      <td>
        <time dateTime={server.createdAt}>
          {new Date(server.createdAt).toISOString().slice(0, 10)}
        </time>
      </td>
      <td>
        <button
          disabled={selected}
          onClick={() => onSelect(server)}
          aria-label={`Delete ${server.name}`}
        >
          Delete
        </button>
      </td>
    </tr>
  );
}

function DirectoryError({
  error,
  retry,
  restart,
}: {
  error: ApiError;
  retry: () => void;
  restart: () => void;
}) {
  const message =
    error.status === 403
      ? 'Staff access is required to list servers.'
      : error.status === 422
        ? 'This page is no longer available. Start again from the first page.'
        : error.status === 401
          ? 'Your session cannot access this list. Sign in again.'
          : error.code === 'invalid_response'
            ? 'The server returned an unexpected response. Try again.'
            : 'Servers could not be loaded. Check your connection or try again later.';
  return (
    <div>
      <p className="error-message" role="alert">
        {message}
      </p>
      {error.status === 422 ? (
        <button onClick={restart}>Back to first page</button>
      ) : (
        error.status !== 401 &&
        error.status !== 403 && <button onClick={retry}>Retry</button>
      )}
    </div>
  );
}

export function ServerDirectory() {
  const directory = useServerDirectory();
  const [selected, setSelected] = useState<ServerSummary>();
  return (
    <section className="server-directory" aria-label="Server directory">
      <SearchForm search={directory.search} />
      {selected && (
        <ServerDeletion
          key={selected.id}
          server={selected}
          onAccepted={directory.restart}
          onClose={() => setSelected(undefined)}
        />
      )}
      <p className="description">
        {directory.q ? `Names starting with “${directory.q}”` : 'All servers'}
      </p>
      <DirectoryResults
        directory={directory}
        onSelect={setSelected}
        selected={!!selected}
      />
      <DirectoryPagination directory={directory} />
    </section>
  );
}

function DirectoryResults({
  directory,
  onSelect,
  selected,
}: Omit<TableProps, 'servers'> & {
  directory: ReturnType<typeof useServerDirectory>;
}) {
  return (
    <div aria-live="polite" aria-busy={directory.loading}>
      {directory.loading && <p role="status">Loading servers…</p>}
      {directory.error && (
        <DirectoryError
          error={directory.error}
          retry={directory.retry}
          restart={directory.restart}
        />
      )}
      {directory.page &&
        (directory.page.servers.length ? (
          <ServerTable
            servers={directory.page.servers}
            onSelect={onSelect}
            selected={selected}
          />
        ) : (
          <p role="status">
            {directory.q
              ? 'No servers match this name prefix.'
              : 'No servers to display.'}
          </p>
        ))}
    </div>
  );
}

function DirectoryPagination({
  directory,
}: {
  directory: ReturnType<typeof useServerDirectory>;
}) {
  return (
    <nav className="server-pagination" aria-label="Server pages">
      <button
        className="secondary-button"
        disabled={directory.loading || directory.pageNumber === 1}
        onClick={directory.previous}
      >
        Previous
      </button>
      <span>Page {directory.pageNumber}</span>
      <button
        className="secondary-button"
        disabled={directory.loading || !directory.page?.nextCursor}
        onClick={directory.next}
      >
        Next
      </button>
    </nav>
  );
}
