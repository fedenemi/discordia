import type { ReactNode } from 'react';
import { useSessionRestoration } from '@discordia/shared';

import './session-bootstrap.css';

/** Keep both login and protected routes behind the completed cookie check. */
export function SessionBootstrap({
  restore,
  children,
}: {
  restore: () => Promise<unknown>;
  children: ReactNode;
}) {
  const { status, retry } = useSessionRestoration(restore);
  if (status === 'ready') return children;
  return (
    <main className="session-bootstrap" aria-live="polite">
      <h1>
        {status === 'restoring'
          ? 'Restaurando sesión…'
          : 'No pudimos comprobar tu sesión'}
      </h1>
      {status === 'unavailable' && (
        <>
          <p>Revisá tu conexión e intentá nuevamente.</p>
          <button className="primary-button" onClick={retry} type="button">
            Reintentar
          </button>
        </>
      )}
    </main>
  );
}
