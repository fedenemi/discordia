import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import './searchable-select.css';

type Item = { id: string; label: string };
type Props = {
  items: readonly Item[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  label: string;
  placeholder: string;
  emptyMessage: string;
  disabled?: boolean;
  loading?: boolean;
};
const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('es');

/** Search is presentation only: the caller supplies authorized, loaded choices.
 * Editing clears the selected UUID immediately; selecting a label captures its
 * distinct UUID. External removal of a choice clears its visible label, and
 * closing the menu never changes assignment state or steals focus.
 */
function useChoiceState(props: Props) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const matches = props.items.filter((item) =>
    normalize(item.label).includes(normalize(query.trim())),
  );
  const selected = props.items.find((item) => item.id === props.selectedId);
  const choose = (item: Item) => {
    if (props.disabled) return;
    props.onSelect(item.id);
    setQuery('');
    setOpen(false);
    setActive(-1);
  };
  useEffect(() => {
    if (open)
      list.current
        ?.querySelector<HTMLElement>('[data-active="true"]')
        ?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);
  return {
    props,
    query,
    setQuery,
    open,
    setOpen,
    active,
    setActive,
    id,
    list,
    matches,
    selected,
    choose,
  };
}
type State = ReturnType<typeof useChoiceState>;

function handleKeys(event: KeyboardEvent<HTMLInputElement>, state: State) {
  if (event.nativeEvent.isComposing) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    state.setOpen(true);
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const next =
      state.active < 0
        ? direction > 0
          ? 0
          : state.matches.length - 1
        : state.active + direction;
    state.setActive(
      state.matches.length
        ? (next + state.matches.length) % state.matches.length
        : -1,
    );
  } else if (event.key === 'Enter' && state.open) {
    const item =
      state.matches[state.active] ??
      (state.matches.length === 1 ? state.matches[0] : undefined);
    if (item) {
      event.preventDefault();
      state.choose(item);
    }
  } else if (event.key === 'Escape' && state.open) {
    event.preventDefault();
    event.stopPropagation();
    state.setOpen(false);
    state.setActive(-1);
  }
}

export function SearchableSelect(props: Props) {
  const state = useChoiceState(props);
  const expanded = state.open && !props.disabled;
  return (
    <div
      className="searchable-select"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          state.setOpen(false);
      }}
    >
      <div className="searchable-select-control">
        <input
          type="search"
          role="combobox"
          autoComplete="off"
          aria-label={props.label}
          placeholder={props.placeholder}
          disabled={props.disabled}
          value={state.selected?.label ?? state.query}
          aria-expanded={expanded}
          aria-autocomplete="list"
          aria-controls={expanded ? state.id : undefined}
          aria-activedescendant={
            expanded && state.matches[state.active]
              ? `${state.id}-${state.active}`
              : undefined
          }
          onFocus={() => {
            state.setOpen(true);
            state.setActive(-1);
          }}
          onClick={() => state.setOpen(true)}
          onKeyDown={(event) => handleKeys(event, state)}
          onChange={(event) => {
            state.setQuery(event.currentTarget.value);
            props.onSelect(null);
            state.setOpen(true);
            state.setActive(-1);
          }}
        />
      </div>
      {expanded && <ChoiceMenu state={state} />}
    </div>
  );
}

function ChoiceMenu({ state }: { state: State }) {
  return (
    <div className="searchable-select-popup">
      <ul
        id={state.id}
        ref={state.list}
        role="listbox"
        aria-label={state.props.label}
      >
        {state.matches.map((item, index) => (
          <li key={item.id} role="presentation">
            <button
              id={`${state.id}-${index}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={state.props.selectedId === item.id}
              data-active={state.active === index}
              onPointerDown={(event) => event.preventDefault()}
              onPointerMove={() => state.setActive(index)}
              onClick={() => state.choose(item)}
            >
              <span>{item.label}</span>
              <span aria-hidden="true">
                {state.props.selectedId === item.id ? '✓' : ''}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {!state.matches.length && (
        <p role="status">
          {state.props.loading ? 'Cargando…' : state.props.emptyMessage}
        </p>
      )}
    </div>
  );
}
