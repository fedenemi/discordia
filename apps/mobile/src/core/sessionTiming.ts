const REFRESH_MARGIN_MS = 60_000;

export function sessionRefreshDelay(
  accessTokenExpiresAt: string,
  now = Date.now(),
): number {
  const expiry = Date.parse(accessTokenExpiresAt);
  if (Number.isNaN(expiry)) return 0;
  return Math.max(0, expiry - now - REFRESH_MARGIN_MS);
}
