/**
 * Every link that opens the app lands on the entry route.
 *
 * The app has one route. Web hands invitations and recovery proof over as
 * `discordia://invite#…` and `discordia://reset-password#…`; without this the
 * router would look for an `invite` or `reset-password` route and show its
 * "unmatched route" screen. The entry route reads the proof from the original
 * link itself (`useURL` in `index.tsx`), so the path carries nothing it needs.
 */
export function redirectSystemPath(): string {
  return '/';
}
