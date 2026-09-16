export function normalizeApiBaseUrl(
  value: unknown,
  variableName: string,
): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${variableName} is required`);
  }
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${variableName} must use HTTP or HTTPS`);
  }
  return url.toString().replace(/\/$/, '');
}
