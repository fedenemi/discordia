import { useEffect, useRef, useState } from 'react';
import type {
  MemberRolesAdapter,
  ProfileNamesReader,
  RolesAdapter,
} from '@discordia/shared';
import { MemberRolesPanel } from './MemberRolesPanel';

type Props = {
  serverId: string;
  adapter?: RolesAdapter & MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  inline?: boolean;
  ownAvatarUrl?: string | null;
};

/** The entry owns the modal's open lifetime and focus return after dismissal. */
function useMemberRolesEntry() {
  const [open, setOpen] = useState(false);
  const entry = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (!open && restoreFocus.current) {
      restoreFocus.current = false;
      entry.current?.focus();
    }
  }, [open]);
  return {
    open,
    entry,
    openPanel: () => setOpen(true),
    closePanel: () => {
      restoreFocus.current = true;
      setOpen(false);
    },
  };
}

/** Inline administration mounts the existing owner immediately and retains it
 * across section switches. The standalone entry keeps its own dismissal lifetime.
 */
export function MemberRolesEntry({
  serverId,
  adapter,
  profileNamesReader,
  inline,
  ownAvatarUrl,
}: Props) {
  const controls = useMemberRolesEntry();
  return (
    <>
      {!inline && (
        <button
          ref={controls.entry}
          type="button"
          aria-expanded={controls.open}
          disabled={!adapter || !profileNamesReader}
          onClick={controls.openPanel}
        >
          Roles de miembros
        </button>
      )}
      {(inline || controls.open) && adapter && profileNamesReader && (
        <MemberRolesPanel
          serverId={serverId}
          adapter={adapter}
          profileNamesReader={profileNamesReader}
          onClose={controls.closePanel}
          inline={inline}
          ownAvatarUrl={ownAvatarUrl}
        />
      )}
      {inline && (!adapter || !profileNamesReader) && (
        <p className="servers-hint">
          La administración de miembros no está disponible.
        </p>
      )}
    </>
  );
}
