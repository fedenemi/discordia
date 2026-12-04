import type { ServerChannel, ServerDetail } from './servers';

const clock = new Intl.DateTimeFormat('es-AR', { timeStyle: 'short' });
const stamp = new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short',
  timeStyle: 'short',
});

function sameLocalDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/**
 * Why the composer of a server channel is disabled, or `''` when the member
 * may write. It only reads the hints Servers puts in navigation: a missing
 * hint means "may write", and Communications still refuses a send that a stale
 * hint allowed, so this never grants anything.
 */
export function channelSendNotice(
  detail: Pick<ServerDetail, 'muteExpiresAt'>,
  channel: Pick<ServerChannel, 'canSendMessages'>,
  now: Date = new Date(),
): string {
  if (channel.canSendMessages !== false) return '';
  if (!detail.muteExpiresAt) return 'No podés escribir en este canal.';
  const until = new Date(detail.muteExpiresAt);
  // A mute can last days, so a deadline on another day also names its date.
  const deadline = sameLocalDay(until, now)
    ? clock.format(until)
    : `el ${stamp.format(until)}`;
  const notice = `Estás silenciado hasta ${deadline}`;
  // Some es-AR locale data ends a time with "p. m.": no second full stop then.
  return notice.endsWith('.') ? notice : `${notice}.`;
}
