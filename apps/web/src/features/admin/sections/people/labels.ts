import type {
  ChannelOverridePermission,
  ChannelPermissionChoice,
  RolePermission,
} from '@discordia/shared';

type Text = { label: string; description: string };

/**
 * Presentation text for the Servers permission vocabulary. The keys are the
 * wire values; the server alone decides what each one actually allows.
 */
export const PERMISSION_TEXT: Record<RolePermission, Text> = {
  administrator: {
    label: 'Administrador',
    description: 'Todos los permisos del servidor, sin excepciones.',
  },
  manage_roles: {
    label: 'Gestionar roles',
    description:
      'Crear, editar, ordenar y asignar roles por debajo del propio.',
  },
  manage_channels: {
    label: 'Gestionar canales',
    description: 'Crear, editar, mover y eliminar canales y categorías.',
  },
  manage_messages: {
    label: 'Gestionar mensajes',
    description: 'Eliminar mensajes de otros miembros.',
  },
  manage_emojis: {
    label: 'Gestionar emojis',
    description: 'Subir y eliminar los emojis propios del servidor.',
  },
  ban_members: {
    label: 'Moderar miembros',
    description: 'Silenciar, expulsar y banear miembros de menor jerarquía.',
  },
  create_invites: {
    label: 'Crear invitaciones',
    description: 'Generar enlaces para sumar gente al servidor.',
  },
  mention_everyone: {
    label: 'Mencionar a todos',
    description: 'Usar @everyone para notificar a todo el servidor.',
  },
  view_channels: {
    label: 'Ver canales',
    description: 'Ver los canales y leer su historial.',
  },
  send_messages: {
    label: 'Enviar mensajes',
    description: 'Escribir en los canales de texto.',
  },
  add_reactions: {
    label: 'Reaccionar',
    description: 'Agregar reacciones a los mensajes.',
  },
  connect_voice: {
    label: 'Entrar a voz',
    description: 'Unirse a los canales de voz.',
  },
  speak: {
    label: 'Hablar',
    description: 'Transmitir audio en los canales de voz.',
  },
};

/** Editor order: the broadest grants first, then text, then voice. */
export const PERMISSION_ORDER = Object.keys(
  PERMISSION_TEXT,
) as readonly RolePermission[];

export const OVERRIDE_LABELS: Record<ChannelOverridePermission, string> = {
  view_channels: PERMISSION_TEXT.view_channels.label,
  send_messages: PERMISSION_TEXT.send_messages.label,
  add_reactions: PERMISSION_TEXT.add_reactions.label,
  manage_messages: PERMISSION_TEXT.manage_messages.label,
  connect_voice: PERMISSION_TEXT.connect_voice.label,
  speak: PERMISSION_TEXT.speak.label,
};

export const CHOICE_OPTIONS: readonly {
  value: ChannelPermissionChoice;
  label: string;
}[] = [
  { value: 'inherit', label: 'Heredar' },
  { value: 'allow', label: 'Permitir' },
  { value: 'deny', label: 'Denegar' },
];

/** Add or remove one permission from an explicit grant list. */
export function togglePermission(
  current: readonly RolePermission[],
  permission: RolePermission,
): RolePermission[] {
  return current.includes(permission)
    ? current.filter((item) => item !== permission)
    : [...current, permission];
}

const dateTime = new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short',
  timeStyle: 'short',
});

/** Short local date and time for moderation rows. */
export function shortDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}
