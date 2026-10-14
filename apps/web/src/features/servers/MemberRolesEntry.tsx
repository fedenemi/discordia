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

/** Keep member-role composition separate from unrelated server actions. */
export function MemberRolesEntry({
  serverId,
  adapter,
  profileNamesReader,
}: Props) {
  const controls = useMemberRolesEntry();
  return (
    <>
      <button
        ref={controls.entry}
        type="button"
        aria-expanded={controls.open}
        disabled={!adapter || !profileNamesReader}
        onClick={controls.openPanel}
      >
        Roles de miembros
      </button>
      {controls.open && adapter && profileNamesReader && (
        <MemberRolesPanel
          serverId={serverId}
          adapter={adapter}
          profileNamesReader={profileNamesReader}
          onClose={controls.closePanel}
        />
      )}
    </>
  );
}
