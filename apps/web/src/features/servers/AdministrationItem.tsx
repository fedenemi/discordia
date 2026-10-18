import { useId, useState, type ReactNode } from 'react';
import './administration-list.css';

type Props = {
  name: string;
  icon?: ReactNode;
  badge?: string;
  locked?: boolean;
  forceOpen?: boolean;
  children: ReactNode;
};

/** Presentation only. Keeping details mounted preserves controls and recovery
 * owned by the surrounding feature when a card is collapsed.
 */
export function AdministrationItem(props: Props) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const open = expanded || Boolean(props.forceOpen);
  return (
    <li className="administration-item">
      <AdministrationItemHeading
        {...props}
        open={open}
        id={id}
        toggle={() => setExpanded(!expanded)}
      />
      <div id={id} className="administration-item-content" hidden={!open}>
        {props.children}
      </div>
    </li>
  );
}

function AdministrationItemHeading(
  props: Props & { open: boolean; id: string; toggle: () => void },
) {
  return (
    <button
      type="button"
      className="administration-item-toggle"
      aria-expanded={props.open}
      aria-controls={props.id}
      disabled={props.locked}
      title={props.name}
      onClick={props.toggle}
    >
      {props.icon && (
        <span className="administration-item-icon">{props.icon}</span>
      )}
      <span className="administration-item-name">{props.name}</span>
      {props.badge && (
        <span className="administration-item-badge">{props.badge}</span>
      )}
      <svg
        className="administration-item-chevron"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
  );
}

/** Match only the metadata already supplied by the authorized feature owner. */
export const matchesAdministrationSearch = (
  query: string,
  ...values: string[]
) => {
  const normalize = (value: string) =>
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('es');
  return values.some((value) =>
    normalize(value).includes(normalize(query.trim())),
  );
};
