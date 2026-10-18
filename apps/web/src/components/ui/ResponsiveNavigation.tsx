import { useEffect, useRef, useState, type ReactNode } from 'react';
import './navigation.css';

type Props = {
  children: ReactNode;
  label: string;
  breakpoint: number;
  className: string;
  routeKey: string;
  inline?: boolean;
};

function useCompactNavigation(breakpoint: number) {
  const query = `(max-width: ${breakpoint - 1}px)`;
  const [compact, setCompact] = useState(
    () => window.matchMedia?.(query).matches ?? false,
  );
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return compact;
}

/** Render one navigation tree. A native modal drawer owns focus containment
 * and Escape dismissal below the breakpoint, without owning application routes
 * or restarting the session-wide notification provider.
 */
export function ResponsiveNavigation(props: Props) {
  const compact = useCompactNavigation(props.breakpoint);
  if (!compact || props.inline)
    return (
      <aside aria-label={props.label} className={props.className}>
        {props.children}
      </aside>
    );
  return <NavigationDrawer {...props} />;
}

/** Route changes close the drawer; native dialog dismissal restores focus. */
function NavigationDrawer({ children, label, className, routeKey }: Props) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.close();
    setOpen(false);
  }, [routeKey]);
  return (
    <div className={`navigation-trigger ${className}-trigger`}>
      <NavigationToggle
        label={label}
        open={open}
        onOpen={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      />
      <dialog
        ref={dialog}
        className={`navigation-drawer ${className}`}
        aria-label={label}
        onClose={() => setOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
      >
        <div className="navigation-drawer-heading">
          <strong>{label}</strong>
          <button type="button" onClick={() => dialog.current?.close()}>
            Cerrar
          </button>
        </div>
        {children}
      </dialog>
    </div>
  );
}

function NavigationToggle({
  label,
  open,
  onOpen,
}: {
  label: string;
  open: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onOpen}
    >
      <span aria-hidden="true">☰</span> {label}
    </button>
  );
}
