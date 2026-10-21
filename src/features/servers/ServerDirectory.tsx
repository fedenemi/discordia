import { useState, type FormEvent } from 'react';

import { ApiError } from '../../lib/api/http';
import { type ServerSummary } from './servers';
import { useServerDirectory } from './useServerDirectory';
import { ServerSuspension } from './ServerSuspension';
import './servers.css';

function SearchForm({
  search,
  disabled,
}: {
  search: (q: string) => void;
  disabled: boolean;
}) {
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
          disabled={disabled}
          maxLength={100}
          value={draft}
          onChange={event => setDraft(event.target.value)}
        />
        <button type="submit" disabled={disabled}>
          Search
        </button>
      </div>
      <p className="description">Case-insensitive. Leave empty to show all servers.</p>
    </form>
  );
}

type TableProps = {
  servers: ServerSummary[];
  disabled: boolean;
  select: (server: ServerSummary) => void;
};

function ServerTable({ servers, disabled, select }: TableProps) {
  return (
    <div className="server-table-scroll">
      <table className="server-table">
        <caption>Current memberships, including the owner. Dates shown in UTC.</caption>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Members</th>
            <th scope="col">Created (UTC)</th>
            <th scope="col">Status</th>
            <th scope="col">Action</th>
          </tr>
        </thead>
        <tbody>
          {servers.map(server => (
            <ServerRow
              key={server.id}
              server={server}
              disabled={disabled}
              select={select}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ServerRow({
  server,
  disabled,
  select,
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
      <td>{server.suspendedAt === null ? 'Active' : 'Suspended'}</td>
      <td>
        <button
          className="secondary-button"
          disabled={disabled}
          onClick={() => select(server)}
        >
          {server.suspendedAt === null ? 'Suspend' : 'Reactivate'}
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
  const [selected, setSelected] = useState<ServerSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  function refresh(message: string) {
    setSelected(null);
    setNotice(message);
    directory.retry();
  }
  return (
    <section className="server-directory" aria-label="Server directory">
      <SearchForm search={directory.search} disabled={busy} />
      <p className="description">
        {directory.q ? `Names starting with “${directory.q}”` : 'All servers'}
      </p>
      {notice && <p role="status">{notice}</p>}
      {selected && (
        <ServerSuspension
          server={selected}
          busy={busy}
          onBusy={setBusy}
          onCancel={() => setSelected(null)}
          onComplete={refresh}
        />
      )}
      <DirectoryResults
        directory={directory}
        disabled={busy || selected !== null}
        select={setSelected}
      />
      <DirectoryPagination directory={directory} disabled={busy} />
    </section>
  );
}

function DirectoryResults({
  directory,
  disabled,
  select,
}: {
  directory: ReturnType<typeof useServerDirectory>;
} & Omit<TableProps, 'servers'>) {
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
            disabled={disabled}
            select={select}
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
  disabled,
}: {
  directory: ReturnType<typeof useServerDirectory>;
  disabled: boolean;
}) {
  return (
    <nav className="server-pagination" aria-label="Server pages">
      <button
        className="secondary-button"
        disabled={disabled || directory.loading || directory.pageNumber === 1}
        onClick={directory.previous}
      >
        Previous
      </button>
      <span>Page {directory.pageNumber}</span>
      <button
        className="secondary-button"
        disabled={disabled || directory.loading || !directory.page?.nextCursor}
        onClick={directory.next}
      >
        Next
      </button>
    </nav>
  );
}
