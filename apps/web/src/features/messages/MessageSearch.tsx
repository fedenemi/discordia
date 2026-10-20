import { useState } from 'react';
import {
  useMessageSearchMembers,
  useMessageSearchResultNames,
  useServerMessageSearch,
  type MemberRolesAdapter,
  type MessageSearchReader,
  type ProfileNamesReader,
  type RefreshSessionHandler,
  type ServerDetail,
} from '@discordia/shared';
import { SearchableSelect } from '../../components/ui/SearchableSelect';
import { useWorkspaceDialog } from '../../components/ui/useWorkspaceDialog';
import './message-search.css';

export type MessageSearchProps = {
  server: ServerDetail;
  reader: MessageSearchReader;
  membersAdapter?: MemberRolesAdapter;
  namesReader?: ProfileNamesReader;
  refreshSession?: RefreshSessionHandler;
};

/** Opening search never replaces the conversation or its draft. Native dialog
 * focus containment and restoration reuse the workspace's modal lifecycle.
 */
export function MessageSearchEntry(props: MessageSearchProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="servers-quiet"
        onClick={() => setOpen(true)}
      >
        Buscar mensajes
      </button>
      {open && <MessageSearchPanel {...props} close={() => setOpen(false)} />}
    </>
  );
}

type SearchModel = ReturnType<typeof useServerMessageSearch>;
type FormProps = MessageSearchProps & { model: SearchModel };

export function MessageSearchPanel(
  props: MessageSearchProps & { close: () => void },
) {
  const dialog = useWorkspaceDialog(true);
  const visibility = props.server.channels
    .map((channel) => channel.id)
    .sort()
    .join(',');
  const model = useServerMessageSearch(
    props.server.id,
    props.reader,
    visibility,
    props.refreshSession,
  );
  return (
    <dialog
      ref={dialog.dialog}
      className="workspace-dialog message-search"
      data-state="open"
      aria-labelledby="message-search-title"
      onCancel={(event) => {
        event.preventDefault();
        props.close();
      }}
    >
      <header className="message-search-heading">
        <h2 id="message-search-title" ref={dialog.heading} tabIndex={-1}>
          Buscar mensajes
        </h2>
        <button
          type="button"
          aria-label="Cerrar búsqueda"
          onClick={props.close}
        >
          Cerrar
        </button>
      </header>
      <p>{props.server.name}</p>
      <SearchForm {...props} model={model} />
      <SearchFeedback model={model} />
      <SearchResults {...props} model={model} />
      <PageActions model={model} />
    </dialog>
  );
}

function SearchForm(props: FormProps) {
  const { model } = props;
  return (
    <form
      className="message-search-form"
      onSubmit={(event) => {
        event.preventDefault();
        void model.search();
      }}
    >
      <label>
        Texto
        <input
          type="search"
          value={model.text}
          onChange={(event) => model.setText(event.currentTarget.value)}
        />
      </label>
      <AuthorFilter {...props} />
      {model.authorId && <p>Autor seleccionado: {model.authorId}</p>}
      {model.authorId && (
        <button type="button" onClick={() => model.setAuthorId('')}>
          Quitar autor
        </button>
      )}
      <button
        type="submit"
        disabled={
          model.loading ||
          model.loadingMore ||
          (!model.text.trim() && !model.authorId.trim())
        }
      >
        Buscar
      </button>
    </form>
  );
}

function AuthorFilter(props: FormProps) {
  const { model } = props;
  const [uuidMode, setUuidMode] = useState(false);
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={uuidMode}
          onChange={(event) => {
            setUuidMode(event.currentTarget.checked);
            model.setAuthorId('');
          }}
        />
        Ingresar UUID de autor
      </label>
      {uuidMode ? (
        <label>
          UUID del autor
          <input
            value={model.authorId}
            onChange={(event) => model.setAuthorId(event.currentTarget.value)}
            spellCheck={false}
          />
        </label>
      ) : props.membersAdapter && props.namesReader ? (
        <MemberPicker
          serverId={props.server.id}
          adapter={props.membersAdapter}
          reader={props.namesReader}
          value={model.authorId}
          select={model.setAuthorId}
        />
      ) : (
        <p>Seleccioná «Ingresar UUID de autor» para filtrar por autor.</p>
      )}
    </>
  );
}

function SearchResults(props: FormProps) {
  const { model } = props;
  const names = useMessageSearchResultNames(
    props.server.id,
    model.items,
    props.namesReader,
  );
  return (
    <ol
      className="message-search-results"
      aria-label="Resultados de búsqueda"
      aria-busy={model.loading || model.loadingMore}
    >
      {model.items.map((item) => (
        <li key={item.id}>
          <div>
            <strong>{names.get(item.authorId) ?? item.authorId}</strong> · #
            {props.server.channels.find(
              (channel) => channel.id === item.channelId,
            )?.name ?? item.channelId}
          </div>
          <time dateTime={item.createdAt}>
            {new Date(item.createdAt).toLocaleString('es-AR')}
          </time>
          {item.editedAt && <span> · editado</span>}
          <p>{item.content}</p>
          <button
            type="button"
            onClick={() => model.setAuthorId(item.authorId)}
          >
            Filtrar por autor {names.get(item.authorId) ?? item.authorId}
          </button>
        </li>
      ))}
    </ol>
  );
}

function PageActions({ model }: { model: SearchModel }) {
  return (
    <>
      {model.cursor && !model.error && (
        <button
          type="button"
          disabled={model.loadingMore}
          onClick={() => void model.loadMore()}
        >
          Cargar más
        </button>
      )}
      {model.loaded && (
        <button
          type="button"
          disabled={model.loading || model.loadingMore}
          onClick={() => void model.search()}
        >
          Actualizar resultados
        </button>
      )}
    </>
  );
}

function SearchFeedback({
  model,
}: {
  model: ReturnType<typeof useServerMessageSearch>;
}) {
  return (
    <>
      <p role="status">
        {model.loading
          ? 'Buscando…'
          : model.loadingMore
            ? 'Cargando más resultados…'
            : model.loaded && !model.items.length
              ? 'No hay mensajes que coincidan.'
              : !model.loaded && !model.error
                ? 'Ingresá texto o elegí un autor para buscar.'
                : ''}
      </p>
      {model.error && (
        <div role="alert">
          <p>{model.error.message}</p>
          {model.error.code === 'unavailable' && (
            <button type="button" onClick={() => void model.retry()}>
              Reintentar búsqueda
            </button>
          )}
          {model.error.code === 'session_expired' && model.canRecover && (
            <button
              type="button"
              disabled={model.recovering}
              onClick={() => void model.recover()}
            >
              Recuperar sesión
            </button>
          )}
        </div>
      )}
    </>
  );
}

type PickerProps = {
  serverId: string;
  adapter: MemberRolesAdapter;
  reader: ProfileNamesReader;
  value: string;
  select: (id: string) => void;
};
function MemberPicker({
  serverId,
  adapter,
  reader,
  value,
  select,
}: PickerProps) {
  const { roster, options } = useMessageSearchMembers(
    serverId,
    adapter,
    reader,
  );
  if (roster.error?.code === 'forbidden')
    return (
      <p>
        El listado de miembros requiere permisos de gestión. Podés ingresar el
        UUID o elegir un autor de los resultados.
      </p>
    );
  return (
    <div>
      <SearchableSelect
        items={options.map((option) => ({
          ...option,
          label: `${option.label} (${option.id})`,
        }))}
        selectedId={value || null}
        onSelect={(id) => select(id ?? '')}
        label="Autor"
        placeholder="Buscar en miembros cargados"
        emptyMessage="Sin coincidencias en los miembros cargados."
        loading={roster.loading}
      />
      <MemberFeedback roster={roster} />
    </div>
  );
}

function MemberFeedback({
  roster,
}: {
  roster: ReturnType<typeof useMessageSearchMembers>['roster'];
}) {
  return (
    <div>
      {roster.error && (
        <p role="alert">
          No pudimos cargar los miembros. Podés ingresar el UUID del autor.
        </p>
      )}
      {(roster.error || roster.stale) && (
        <button type="button" onClick={() => void roster.refresh()}>
          Reintentar miembros
        </button>
      )}
      {roster.hasMore && (
        <button
          type="button"
          disabled={roster.loadingMore}
          onClick={() => void roster.loadMore()}
        >
          Cargar más miembros
        </button>
      )}
    </div>
  );
}
