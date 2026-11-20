import { useState, type KeyboardEvent } from 'react';

import { Icon, type IconName } from '../../design/icons';
import { Modal } from '../../design/overlays';

export type SwitcherEntry = {
  id: string;
  label: string;
  hint: string;
  icon: IconName;
  onSelect: () => void;
};

/** Case- and accent-insensitive form used to match what the user types. */
export function searchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('es-AR');
}

/** Entries whose label contains the query; labels that start with it go first. */
export function filterEntries(
  entries: readonly SwitcherEntry[],
  query: string,
): SwitcherEntry[] {
  const key = searchKey(query.trim());
  if (!key) return [...entries];
  const matches = entries.filter((entry) =>
    searchKey(entry.label).includes(key),
  );
  const starts = (entry: SwitcherEntry) =>
    searchKey(entry.label).startsWith(key) ? 0 : 1;
  return matches.sort((a, b) => starts(a) - starts(b));
}

const ARROW_STEPS: Record<string, number | undefined> = {
  ArrowDown: 1,
  ArrowUp: -1,
};

type QuickSwitcherProps = {
  entries: readonly SwitcherEntry[];
  onClose: () => void;
};

/**
 * Ctrl+K palette: type to filter servers and channels, move with the arrow
 * keys and press Enter to jump. The list is a listbox owned by the input, so
 * focus never leaves the text field.
 */
export function QuickSwitcher({ entries, onClose }: QuickSwitcherProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const results = filterEntries(entries, query);
  const current = Math.min(active, Math.max(0, results.length - 1));

  const choose = (entry: SwitcherEntry | undefined) => {
    if (!entry) return;
    onClose();
    entry.onSelect();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = ARROW_STEPS[event.key];
    if (!step && event.key !== 'Enter') return;
    event.preventDefault();
    const count = Math.max(1, results.length);
    if (step) setActive((current + step + count) % count);
    else choose(results[current]);
  };

  return (
    <Modal title="Ir a…" onClose={onClose}>
      <input
        className="switcher__input"
        role="combobox"
        aria-label="Buscar servidor o canal"
        aria-expanded="true"
        aria-controls="switcher-results"
        aria-activedescendant={
          results[current] ? `switcher-${results[current].id}` : undefined
        }
        placeholder="Buscá un servidor o un canal"
        value={query}
        autoFocus
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
      />
      <Results
        results={results}
        current={current}
        onHover={setActive}
        onChoose={choose}
      />
    </Modal>
  );
}

type ResultsProps = {
  results: readonly SwitcherEntry[];
  current: number;
  onHover: (index: number) => void;
  onChoose: (entry: SwitcherEntry) => void;
};

function Results({ results, current, onHover, onChoose }: ResultsProps) {
  return (
    <ul id="switcher-results" className="switcher__list" role="listbox">
      {results.map((entry, index) => (
        <li
          key={entry.id}
          id={`switcher-${entry.id}`}
          role="option"
          aria-selected={index === current}
          className={`switcher__item ${index === current ? 'is-active' : ''}`}
          onMouseEnter={() => onHover(index)}
          onClick={() => onChoose(entry)}
        >
          <Icon name={entry.icon} size={16} />
          <span>{entry.label}</span>
          <small>{entry.hint}</small>
        </li>
      ))}
      {results.length === 0 ? (
        <li className="switcher__empty">Sin resultados.</li>
      ) : null}
    </ul>
  );
}
