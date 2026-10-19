import type { ReactNode } from 'react';

export function BackofficeHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="backoffice-header">
      <div className="backoffice-brand">
        <span className="brand-name">Backoffice</span>
        <span className="brand-divider" aria-hidden="true">
          /
        </span>
        <span className="brand-project">Discordia</span>
      </div>
      {children && <div className="header-actions">{children}</div>}
    </header>
  );
}
