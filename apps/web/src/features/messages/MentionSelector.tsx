import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
} from 'react';
import {
  type MentionOption,
  type MentionOptionKind,
  type MentionOptionsReader,
  type MentionTarget,
  type ProfileNamesReader,
  type ProfileSummariesReader,
  useMentionOptions,
} from '@discordia/shared';

export type MentionSelectorHandle = {
  moveDown: () => void;
  moveUp: () => void;
  selectActive: () => boolean;
  activeId: string | undefined;
};

type Item = Readonly<{
  id: string;
  kind: 'user' | 'role' | 'everyone';
  label: string;
  insertLabel: string;
  target: MentionTarget;
  badge: string;
  secondary?: string;
}>;

export type MentionSelectorProps = Readonly<{
  serverId: string;
  channelId: string;
  query: string;
  reader: MentionOptionsReader;
  profileNamesReader?: ProfileNamesReader;
  profileSummariesReader?: ProfileSummariesReader;
  roles?: readonly MentionOption[];
  onSelect: (target: MentionTarget, label: string) => void;
  onClose: () => void;
}>;

export const MentionSelector = forwardRef<
  MentionSelectorHandle,
  MentionSelectorProps
>(function MentionSelector(props, ref) {
  const {
    serverId,
    channelId,
    query,
    reader,
    profileNamesReader,
    profileSummariesReader,
    roles,
    onSelect,
    onClose,
  } = props;
  const [kind, setKind] = useState<MentionOptionKind>('user');
  const mention = useMentionOptions(
    serverId,
    channelId,
    kind,
    reader,
    profileSummariesReader ?? profileNamesReader,
    query,
  );
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const items = useMemo<readonly Item[]>(() => {
    const list: Item[] = [];
    const normalizedQuery = query.trim().toLowerCase();
    const matchesEveryone =
      'everyone'.includes(normalizedQuery) || 'todos'.includes(normalizedQuery);

    if (
      mention.canMentionEveryone &&
      (kind === 'role' || (normalizedQuery && matchesEveryone))
    ) {
      list.push({
        id: 'everyone',
        kind: 'everyone',
        label: 'everyone',
        insertLabel: 'everyone',
        target: { kind: 'everyone' },
        badge: 'Todos',
        secondary: 'Notificar a todos en el canal',
      });
    }

    for (const option of mention.options) {
      if (option.kind === 'role') {
        list.push({
          id: option.targetId,
          kind: 'role',
          label: option.name,
          insertLabel: option.name,
          target: { kind: 'role', targetId: option.targetId },
          badge: 'Rol',
        });
      } else {
        const hasCustomLabel = option.label !== option.targetId;
        list.push({
          id: option.targetId,
          kind: 'user',
          label: option.label,
          insertLabel: option.label,
          target: { kind: 'user', targetId: option.targetId },
          badge: 'Usuario',
          secondary: hasCustomLabel ? option.targetId : undefined,
        });
      }
    }

    if (mention.canMentionEveryone && roles) {
      for (const role of roles) {
        if (role.kind !== 'role') continue;
        const matchesRole =
          normalizedQuery.length === 0 ||
          role.name.toLowerCase().includes(normalizedQuery);
        if (kind === 'role' || (normalizedQuery && matchesRole)) {
          if (!list.some((item) => item.id === role.targetId)) {
            list.push({
              id: role.targetId,
              kind: 'role',
              label: role.name,
              insertLabel: role.name,
              target: { kind: 'role', targetId: role.targetId },
              badge: 'Rol',
            });
          }
        }
      }
    }

    return list;
  }, [mention.options, mention.canMentionEveryone, kind, query, roles]);

  useEffect(() => {
    if (activeIndex >= items.length) {
      setActiveIndex(0);
    }
  }, [items.length, activeIndex]);

  useImperativeHandle(
    ref,
    () => ({
      moveDown() {
        setActiveIndex((prev) =>
          items.length ? (prev + 1) % items.length : 0,
        );
      },
      moveUp() {
        setActiveIndex((prev) =>
          items.length ? (prev - 1 + items.length) % items.length : 0,
        );
      },
      selectActive() {
        const active = items[activeIndex];
        if (active) {
          onSelect(active.target, active.insertLabel);
          return true;
        }
        return false;
      },
      activeId: items[activeIndex]
        ? `mention-option-${items[activeIndex].id}`
        : undefined,
    }),
    [items, activeIndex, onSelect],
  );

  return (
    <div
      className="mention-selector"
      role="region"
      aria-label="Sugerencias de menciones"
    >
      <div className="mention-selector__header">
        {mention.canMentionEveryone && (
          <div className="mention-selector__tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={kind === 'user'}
              className={`mention-selector__tab${kind === 'user' ? ' is-active' : ''}`}
              onClick={() => {
                setKind('user');
                setActiveIndex(0);
              }}
            >
              Miembros
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={kind === 'role'}
              className={`mention-selector__tab${kind === 'role' ? ' is-active' : ''}`}
              onClick={() => {
                setKind('role');
                setActiveIndex(0);
              }}
            >
              Roles
            </button>
          </div>
        )}
        <button
          type="button"
          className="mention-selector__close"
          aria-label="Cerrar sugerencias"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      {mention.loading && (
        <p className="mention-selector__status" role="status">
          Cargando opciones…
        </p>
      )}

      {mention.error && (
        <div className="mention-selector__error" role="alert">
          <p>{mention.error.message}</p>
          <button
            type="button"
            className="mention-selector__retry"
            onClick={mention.retry}
          >
            Reintentar
          </button>
        </div>
      )}

      {mention.filterIsPartial && (
        <p className="mention-selector__notice" role="note">
          La búsqueda solo abarca las páginas cargadas.
        </p>
      )}

      {mention.loaded &&
        !mention.loading &&
        items.length === 0 &&
        !mention.error && (
          <p className="mention-selector__empty" role="status">
            No se encontraron opciones.
          </p>
        )}

      <ul
        id="mention-options-list"
        className="mention-selector__list"
        role="listbox"
        aria-label="Opciones de mención"
      >
        {items.map((item, index) => {
          const isSelected = index === activeIndex;
          return (
            <li
              key={`${item.kind}-${item.id}`}
              id={`mention-option-${item.id}`}
              role="option"
              aria-selected={isSelected}
              className={`mention-selector__item${isSelected ? ' is-selected' : ''}`}
              onMouseEnter={() => setActiveIndex(index)}
              onMouseDown={(event) => {
                // Prevent input blur before selection
                event.preventDefault();
              }}
              onClick={() => onSelect(item.target, item.insertLabel)}
            >
              <div className="mention-selector__item-main">
                <span className="mention-selector__item-label">
                  @{item.label}
                </span>
                <span
                  className={`mention-selector__badge mention-selector__badge--${item.kind}`}
                >
                  {item.badge}
                </span>
              </div>
              {item.secondary && (
                <small className="mention-selector__item-sub">
                  {item.secondary}
                </small>
              )}
            </li>
          );
        })}
      </ul>

      {mention.hasMore && (
        <div className="mention-selector__footer">
          <button
            type="button"
            className="mention-selector__more"
            disabled={mention.loading}
            onClick={() => void mention.loadMore()}
          >
            {mention.loading ? 'Cargando más…' : 'Cargar más resultados'}
          </button>
        </div>
      )}
    </div>
  );
});
