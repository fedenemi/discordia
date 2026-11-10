import {
  createContext,
  useContext,
  useEffect,
  useState,
  type PropsWithChildren,
} from 'react';
import {
  useAuthSession,
  usePresence,
  usePublicProfile,
  type PublicProfileAdapter,
} from '@discordia/shared';
import { useWorkspaceDialog } from '../../components/ui/useWorkspaceDialog';
import { PublicProfile } from './PublicProfile';

const Context = createContext<((userId: string) => void) | null>(null);
type Selection = { target: string; userId: string; sessionId: string };
/** The root supplies transport explicitly; importing an isolated message/member
 * component never loads environment configuration or creates a profile session. */
export function PublicProfileProvider({
  adapter,
  children,
}: PropsWithChildren<{ adapter: PublicProfileAdapter }>) {
  const { session } = useAuthSession();
  const [selection, select] = useState<Selection | null>(null);
  const [active, setActive] = useState(document.visibilityState !== 'hidden');
  const target =
    selection &&
    selection.userId === session?.identity.userId &&
    selection.sessionId === session?.identity.sessionId
      ? selection.target
      : null;
  const model = usePublicProfile(adapter, target, active);
  const presence = usePresence(
    model.status === 'ready' && model.profile ? [model.profile.userId] : [],
  );
  const close = () => select(null);
  useEffect(() => bindProfileVisibility(setActive, close), []);
  const open = (userId: string) => {
    if (session)
      select({
        target: userId,
        userId: session.identity.userId,
        sessionId: session.identity.sessionId,
      });
  };
  return (
    <Context.Provider value={open}>
      {children}
      <PublicProfileDialog open={Boolean(target)} close={close}>
        <PublicProfile
          model={model}
          onClose={close}
          presenceStatus={target ? presence.statuses.get(target) : undefined}
        />
      </PublicProfileDialog>
    </Context.Provider>
  );
}
function bindProfileVisibility(
  setActive: (active: boolean) => void,
  close: () => void,
) {
  const visibility = () => setActive(document.visibilityState !== 'hidden');
  const blur = () => setActive(false);
  window.addEventListener('blur', blur);
  window.addEventListener('focus', visibility);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('popstate', close);
  window.addEventListener('hashchange', close);
  return () => {
    window.removeEventListener('blur', blur);
    window.removeEventListener('focus', visibility);
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('popstate', close);
    window.removeEventListener('hashchange', close);
  };
}
function PublicProfileDialog({
  open,
  close,
  children,
}: PropsWithChildren<{ open: boolean; close(): void }>) {
  const modal = useWorkspaceDialog(open);
  return (
    <dialog
      ref={modal.dialog}
      className="workspace-dialog public-profile-dialog"
      data-state={open ? 'open' : 'closed'}
      aria-label="Perfil público"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      {modal.present && children}
    </dialog>
  );
}
export function PublicProfileTrigger({
  userId,
  label,
  children,
}: PropsWithChildren<{ userId: string; label: string }>) {
  const open = useContext(Context);
  if (!open) return <>{children}</>;
  return (
    <button
      type="button"
      className="public-profile-trigger"
      aria-label={label}
      onClick={() => open(userId)}
    >
      {children}
    </button>
  );
}
