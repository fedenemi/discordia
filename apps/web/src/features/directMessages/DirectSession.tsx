import {
  useDirectMessages,
  useOptionalDirectSession,
  useAuthSession,
  type DirectRecipient,
  type DirectSession,
} from '@discordia/shared';
import { DirectMessages } from './DirectMessages';
export function bindWebDirectLifecycle(owner: DirectSession) {
  const visibility = () =>
    document.visibilityState === 'hidden' ? owner.suspend() : owner.resume();
  visibility();
  document.addEventListener('visibilitychange', visibility);
  const online = () => owner.start();
  window.addEventListener('online', online);
  return () => {
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('online', online);
  };
}
function openDirect() {
  window.location.hash = 'direct';
}
export function DirectMessagesEntry({
  expanded,
  close,
}: {
  expanded: boolean;
  close: () => void;
}) {
  return (
    <button
      type="button"
      className="dm-navigation-entry"
      title="Mensajes directos"
      aria-label="Mensajes directos"
      onClick={() => {
        close();
        openDirect();
      }}
    >
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        aria-hidden="true"
      >
        <path d="M4 4h16v12H9l-5 4V4Z" />
        <path d="M8 8h8M8 12h5" />
      </svg>
      {expanded && <span>Mensajes directos</span>}
    </button>
  );
}

export function DirectMessageAction({
  recipient,
  label = 'Enviar mensaje',
}: {
  recipient: DirectRecipient;
  label?: string;
}) {
  const owner = useOptionalDirectSession();
  const { session } = useAuthSession();
  return recipient.userId !== session?.identity.userId ? (
    <button
      type="button"
      className="dm-contact-action"
      aria-label={`${label} a ${recipient.name}`}
      disabled={!owner}
      title={
        !owner
          ? 'Volvé a iniciar sesión para usar mensajes directos.'
          : undefined
      }
      onClick={() => {
        owner?.select(recipient);
        openDirect();
      }}
    >
      {label}
    </button>
  ) : null;
}
export function ConnectedDirectMessages({
  ownAvatarUrl,
}: {
  ownAvatarUrl?: string | null;
}) {
  const owner = useOptionalDirectSession();
  return owner ? (
    <ActiveDirectMessages ownAvatarUrl={ownAvatarUrl} />
  ) : (
    <section className="dm-session-unavailable" role="alert">
      <h2>Mensajes directos</h2>
      <p>
        No pudimos activar la sesión de mensajes directos. Cerrá sesión y volvé
        a ingresar.
      </p>
    </section>
  );
}
function ActiveDirectMessages({
  ownAvatarUrl,
}: {
  ownAvatarUrl?: string | null;
}) {
  const model = useDirectMessages();
  return (
    <DirectMessages
      key={model.selected?.userId}
      model={model}
      ownAvatarUrl={ownAvatarUrl}
    />
  );
}
