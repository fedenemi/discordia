export type UserBlock = Readonly<{
  userId: string;
  blockedAt: string;
}>;

export type UserBlockPage = Readonly<{
  blocks: readonly UserBlock[];
  nextCursor: string | null;
}>;

export type UserBlocksAdapter = Readonly<{
  list(cursor: string | null, signal: AbortSignal): Promise<UserBlockPage>;
  state(userId: string, signal: AbortSignal): Promise<boolean>;
  block(userId: string, signal: AbortSignal): Promise<void>;
  unblock(userId: string, signal: AbortSignal): Promise<void>;
}>;

export type UserBlockErrorCode =
  | 'cancelled'
  | 'invalid_cursor'
  | 'invalid_target'
  | 'service_unavailable'
  | 'session_expired'
  | 'target_not_found'
  | 'uncertain';

const messages: Record<UserBlockErrorCode, string> = {
  cancelled: '',
  invalid_cursor: 'La lista cambió. Volvé a cargarla.',
  invalid_target: 'Este usuario no se puede bloquear.',
  service_unavailable: 'No pudimos consultar tus bloqueos. Intentá nuevamente.',
  session_expired: 'Tu sesión cambió o venció. Volvé a iniciar sesión.',
  target_not_found: 'Ese usuario ya no está disponible.',
  uncertain:
    'No pudimos confirmar el cambio. Comprobá el estado antes de intentarlo otra vez.',
};

export class UserBlockError extends Error {
  constructor(public readonly code: UserBlockErrorCode) {
    super(messages[code]);
    this.name = 'UserBlockError';
  }
}

export function asUserBlockError(
  value: unknown,
  fallback: UserBlockErrorCode = 'service_unavailable',
): UserBlockError {
  return value instanceof UserBlockError ? value : new UserBlockError(fallback);
}
