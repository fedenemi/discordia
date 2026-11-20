import { useLiveStatus } from '@discordia/shared';
import './live-connection.css';

/**
 * Tell the user the screen may be behind while the session socket is down.
 * Reconnection is automatic and its recovery re-reads what is shown, so this
 * is information only: it offers no refresh control.
 */
export function LiveConnectionBanner() {
  return useLiveStatus() === 'reconnecting' ? (
    <p className="live-connection-banner" role="status" aria-live="polite">
      Reconectando…
    </p>
  ) : null;
}
