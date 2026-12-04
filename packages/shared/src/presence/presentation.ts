import type { ActivityPreference, PresenceStatus } from './protocol';

export type VisualPresenceStatus = PresenceStatus | 'unavailable';

export type PresencePresentation = Readonly<{
  status: VisualPresenceStatus;
  label: string;
  symbol: string;
  colorKey: VisualPresenceStatus;
  ariaLabel: string;
}>;

export type ActivityPreferenceOption = Readonly<{
  value: ActivityPreference;
  label: string;
  description: string;
}>;

export const ACTIVITY_PREFERENCE_OPTIONS: readonly ActivityPreferenceOption[] =
  [
    {
      value: 'automatic',
      label: 'Automático',
      description: 'Actualiza tu estado según la actividad de la aplicación.',
    },
    {
      value: 'do_not_disturb',
      label: 'No molestar',
      description: 'Muestra tu estado como No molestar a los demás miembros.',
    },
    {
      value: 'invisible',
      label: 'Invisible',
      description: 'Apareces como desconectado sin revelar tu preferencia.',
    },
  ] as const;

const PRESENTATIONS: Record<VisualPresenceStatus, PresencePresentation> = {
  online: {
    status: 'online',
    label: 'En línea',
    symbol: '●',
    colorKey: 'online',
    ariaLabel: 'En línea',
  },
  idle: {
    status: 'idle',
    label: 'Ausente',
    symbol: '☾',
    colorKey: 'idle',
    ariaLabel: 'Ausente',
  },
  do_not_disturb: {
    status: 'do_not_disturb',
    label: 'No molestar',
    symbol: '⊝',
    colorKey: 'do_not_disturb',
    ariaLabel: 'No molestar',
  },
  offline: {
    status: 'offline',
    label: 'Desconectado',
    symbol: '○',
    colorKey: 'offline',
    ariaLabel: 'Desconectado',
  },
  unavailable: {
    status: 'unavailable',
    label: 'Estado no disponible',
    symbol: '◌',
    colorKey: 'unavailable',
    ariaLabel: 'Estado no disponible',
  },
};

/** Map raw presence or absent observations to human-readable presentation models.
 * Missing or unconfirmed entries become unavailable, preventing connection drops
 * from misrepresenting active members as disconnected.
 */
export function getPresencePresentation(
  status?: PresenceStatus | null,
): PresencePresentation {
  if (status && status in PRESENTATIONS) {
    return PRESENTATIONS[status];
  }
  return PRESENTATIONS.unavailable;
}

/** Activity line of the signed-in user's own profile.
 * A manual preference is what the user chose, so it is named as such: an
 * invisible user is observed as disconnected, and showing "Desconectado" on
 * their own profile would read as a failure. The automatic preference has no
 * fixed value, so it shows the effective presence, which stays "unavailable"
 * while Communications has not confirmed one.
 */
export function getOwnActivityLabel(
  preference?: ActivityPreference | null,
  status?: PresenceStatus | null,
): string {
  if (preference === 'do_not_disturb' || preference === 'invisible') {
    return getActivityPreferenceLabel(preference);
  }
  return getPresencePresentation(status).label;
}

export function getActivityPreferenceLabel(
  preference?: ActivityPreference | null,
): string {
  const match = ACTIVITY_PREFERENCE_OPTIONS.find(
    (opt) => opt.value === preference,
  );
  return match ? match.label : 'No disponible';
}
