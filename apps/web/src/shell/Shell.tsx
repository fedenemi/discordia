import { layout } from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import {
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

import { spring } from '../design/motion';
import './shell.css';

const WIDTH_STORAGE_KEY = 'discordia.sidebarWidth';

function clampWidth(width: number): number {
  return Math.min(
    layout.sidebarMaxWidth,
    Math.max(layout.sidebarMinWidth, Math.round(width)),
  );
}

function storedWidth(): number {
  try {
    const saved = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
    return saved > 0 ? clampWidth(saved) : layout.sidebarWidth;
  } catch {
    return layout.sidebarWidth;
  }
}

/** Sidebar width with pointer and keyboard resizing, remembered per browser. */
function useSidebarWidth() {
  const [width, setWidth] = useState(storedWidth);

  function commit(next: number) {
    const clamped = clampWidth(next);
    setWidth(clamped);
    try {
      localStorage.setItem(WIDTH_STORAGE_KEY, String(clamped));
    } catch {
      // Without storage the width simply resets on the next visit.
    }
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const origin = event.clientX - width;
    const move = (next: PointerEvent) => commit(next.clientX - origin);
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowLeft') commit(width - 12);
    if (event.key === 'ArrowRight') commit(width + 12);
  }

  return { width, onPointerDown, onKeyDown };
}

function SidePanel({ children }: { children?: ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {children ? (
        <motion.aside
          key="panel"
          className="shell__panel"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: layout.panelWidth, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={spring('smooth')}
        >
          <div
            className="shell__panel-inner"
            style={{ width: layout.panelWidth }}
          >
            {children}
          </div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}

type ShellProps = {
  rail: ReactNode;
  sidebar: ReactNode;
  dock: ReactNode;
  topBar: ReactNode;
  children: ReactNode;
  /** Right-hand panel content; `undefined` collapses the column. */
  panel?: ReactNode;
  banner?: ReactNode;
};

/**
 * The four-column desktop frame: server rail, resizable channel sidebar,
 * conversation and an optional right panel. It owns only geometry (pane sizes,
 * the resize handle, the panel slide); every pane's content is passed in, so
 * features never depend on each other through the frame.
 */
export function Shell(props: ShellProps) {
  const sidebar = useSidebarWidth();
  return (
    <div className="shell">
      {props.banner}
      <div className="shell__frame">
        <nav className="shell__rail" aria-label="Servidores">
          {props.rail}
        </nav>
        <aside className="shell__sidebar" style={{ width: sidebar.width }}>
          <div className="shell__sidebar-scroll">{props.sidebar}</div>
          {props.dock}
          <div
            className="shell__resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Ancho de la barra de canales"
            aria-valuemin={layout.sidebarMinWidth}
            aria-valuemax={layout.sidebarMaxWidth}
            aria-valuenow={sidebar.width}
            tabIndex={0}
            onPointerDown={sidebar.onPointerDown}
            onKeyDown={sidebar.onKeyDown}
          />
        </aside>
        <main className="shell__main">
          <header className="shell__topbar">{props.topBar}</header>
          <div className="shell__content">{props.children}</div>
        </main>
        <SidePanel>{props.panel}</SidePanel>
      </div>
    </div>
  );
}
