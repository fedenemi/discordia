import type { PresenceSession } from '@discordia/shared';

/** Hidden tabs keep their lease but cannot report interaction. Browser timer
 * throttling may still expire a lease; a missed ACK forces normal recovery.
 * Events carry no content and only set Shared's coalesced activity bit.
 */
export function bindWebPresenceLifecycle(owner: PresenceSession) {
  const visibility = () =>
    owner.setForeground(document.visibilityState !== 'hidden');
  const interaction = () => {
    if (document.visibilityState !== 'hidden') owner.recordActivity();
  };
  const offline = () => owner.suspend();
  const pagehide = () => owner.suspend();
  const pageshow = () => {
    visibility();
    owner.resume();
  };
  const resumeOnline = () => owner.resume();
  const events = [
    'keydown',
    'pointerdown',
    'pointermove',
    'scroll',
    'input',
  ] as const;
  visibility();
  if (!navigator.onLine) owner.suspend();
  events.forEach((event) =>
    document.addEventListener(event, interaction, {
      capture: true,
      passive: true,
    }),
  );
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('online', resumeOnline);
  window.addEventListener('offline', offline);
  window.addEventListener('pagehide', pagehide);
  window.addEventListener('pageshow', pageshow);
  return () => {
    events.forEach((event) =>
      document.removeEventListener(event, interaction, true),
    );
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('online', resumeOnline);
    window.removeEventListener('offline', offline);
    window.removeEventListener('pagehide', pagehide);
    window.removeEventListener('pageshow', pageshow);
  };
}
