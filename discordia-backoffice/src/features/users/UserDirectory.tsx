import { useState, type SubmitEvent } from 'react';
import { Link } from 'react-router-dom';

import { liveEvents, useLiveRefresh } from '../../lib/live/useLiveRefresh';
import type { UserFilters, UserSummary } from './directory';
import { UserReactivation } from './UserReactivation';
import { UserSuspension } from './UserSuspension';
import { useUserDirectory } from './useUserDirectory';
import './users.css';

export function UserDirectory() {
  const directory = useUserDirectory();
  const [selected, setSelected] = useState<UserSummary | null>(null);
  // Another staff session changed an account: read this page again, unless a
  // review is open; closing or confirming it reloads the page anyway.
  useLiveRefresh([liveEvents.accountsChanged], () => {
    if (!selected && !directory.loading) directory.retry();
  });
  return (
    <section className="user-directory" aria-label="User directory">
      <UserSearch disabled={!!selected} onApply={directory.apply} />
      <div className="directory-actions">
        <p>
          Results update when an account is suspended or reactivated. Search matches the
          start of email or name.
        </p>
      </div>
      <DirectoryResults
        directory={directory}
        disabled={!!selected}
        onSelect={setSelected}
      />
      {selected?.status === 'active' && (
        <UserSuspension
          key={selected.id}
          user={selected}
          onClose={() => setSelected(null)}
          onSuspended={directory.restart}
        />
      )}
      {selected?.status === 'suspended' && (
        <UserReactivation
          key={selected.id}
          user={selected}
          onClose={() => setSelected(null)}
          onReactivated={directory.restart}
        />
      )}
    </section>
  );
}

function UserSearch({
  disabled,
  onApply,
}: {
  disabled: boolean;
  onApply: (filters: UserFilters) => void;
}) {
  return (
    <form className="user-search" onSubmit={event => submitSearch(event, onApply)}>
      <div>
        <label htmlFor="user-search">Email or name</label>
        <input
          id="user-search"
          name="q"
          maxLength={254}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          placeholder="Starts with…"
        />
      </div>
      <div>
        <label htmlFor="user-status">Account status</label>
        <select id="user-status" name="status" disabled={disabled}>
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
        </select>
      </div>
      <button disabled={disabled} type="submit">
        Search users
      </button>
    </form>
  );
}

function UserTable({
  users,
  disabled,
  onSelect,
}: {
  users: UserSummary[];
  disabled: boolean;
  onSelect: (user: UserSummary) => void;
}) {
  if (!users.length) return <p role="status">No users match these filters.</p>;
  return (
    <div
      className="users-table-scroll"
      tabIndex={0}
      role="region"
      aria-label="Users results"
    >
      <table className="users-table">
        <caption className="visually-hidden">User accounts</caption>
        <thead>
          <tr>
            <th scope="col">Account</th>
            <th scope="col">Status</th>
            <th scope="col">Registered (UTC)</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {users.map(user => (
            <UserRow key={user.id} user={user} disabled={disabled} onSelect={onSelect} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DirectoryResults({
  directory,
  disabled,
  onSelect,
}: {
  directory: ReturnType<typeof useUserDirectory>;
  disabled: boolean;
  onSelect: (user: UserSummary) => void;
}) {
  return (
    <>
      {directory.loading && <p role="status">Loading users…</p>}
      {directory.error && (
        <div role="alert" className="error-message">
          <p>{directory.error}</p>
          <button
            onClick={directory.pageNumber > 1 ? directory.restart : directory.retry}
          >
            {directory.pageNumber > 1 ? 'Restart from first page' : 'Retry'}
          </button>
        </div>
      )}
      {directory.page && (
        <>
          <UserTable
            users={directory.page.users}
            disabled={disabled}
            onSelect={onSelect}
          />
          <UserPagination directory={directory} disabled={disabled} />
        </>
      )}
    </>
  );
}

function UserRow({
  user,
  disabled,
  onSelect,
}: {
  user: UserSummary;
  disabled: boolean;
  onSelect: (user: UserSummary) => void;
}) {
  return (
    <tr>
      <td>
        <strong>{user.name}</strong>
        <span>{user.email}</span>
        <code>{user.id}</code>
      </td>
      <td>{user.status === 'active' ? 'Active' : 'Suspended'}</td>
      <td>
        <time dateTime={user.created_at}>
          {new Date(user.created_at).toISOString().slice(0, 10)}
        </time>
      </td>
      <td>
        <Link
          className="investigate-link"
          to={`/users/${user.id}`}
          aria-label={`Investigate ${user.email}`}
        >
          Investigate
        </Link>
        <button
          className="secondary-button"
          disabled={disabled}
          aria-label={`${user.status === 'active' ? 'Suspend' : 'Reactivate'} ${user.email}`}
          onClick={() => onSelect(user)}
        >
          {user.status === 'active' ? 'Suspend' : 'Reactivate'}
        </button>
      </td>
    </tr>
  );
}

function submitSearch(
  event: SubmitEvent<HTMLFormElement>,
  onApply: (filters: UserFilters) => void,
) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const status = data.get('status');
  onApply({
    q: String(data.get('q') ?? '').trim(),
    status: status === 'active' || status === 'suspended' ? status : '',
  });
}

function UserPagination({
  directory,
  disabled,
}: {
  directory: ReturnType<typeof useUserDirectory>;
  disabled: boolean;
}) {
  return (
    <nav className="directory-pagination" aria-label="User pages">
      <button
        disabled={directory.pageNumber === 1 || disabled}
        onClick={directory.previous}
      >
        Previous
      </button>
      <span>Page {directory.pageNumber}</span>
      <button
        disabled={!directory.page?.next_cursor || disabled}
        onClick={directory.next}
      >
        Next
      </button>
    </nav>
  );
}
