import type { ThemeName } from '@discordia/shared';

import { Icon } from '../design/icons';
import { Avatar, IconButton, type PresenceTone } from '../design/primitives';

type UserDockProps = {
  name: string;
  detail: string;
  avatarUrl?: string | null;
  presence?: PresenceTone;
  theme: ThemeName;
  onToggleTheme: () => void;
  onLogOut: () => void;
  onOpenSettings?: () => void;
  onOpenNotifications?: () => void;
};

/** The signed-in user's strip at the bottom of the sidebar. */
export function UserDock({
  name,
  detail,
  avatarUrl,
  presence = 'online',
  theme,
  onToggleTheme,
  onLogOut,
  onOpenSettings,
  onOpenNotifications,
}: UserDockProps) {
  return (
    <div className="dock">
      <Avatar name={name} src={avatarUrl} size={30} presence={presence} />
      <div className="dock__identity">
        <strong>{name}</strong>
        <span>{detail}</span>
      </div>
      {onOpenNotifications ? (
        <IconButton label="Notificaciones" onClick={onOpenNotifications}>
          <Icon name="bell" />
        </IconButton>
      ) : null}
      {onOpenSettings ? (
        <IconButton label="Tu cuenta" onClick={onOpenSettings}>
          <Icon name="settings" />
        </IconButton>
      ) : null}
      <IconButton
        label={theme === 'dark' ? 'Usar tema claro' : 'Usar tema oscuro'}
        onClick={onToggleTheme}
      >
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      </IconButton>
      <IconButton label="Cerrar sesión" onClick={onLogOut}>
        <Icon name="logout" />
      </IconButton>
    </div>
  );
}
