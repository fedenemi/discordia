/** Browser-visible Gateway configuration. No service credentials belong here. */
const configuredBase = import.meta.env.VITE_API_BASE_URL?.trim() || '/api';
const parsedBase = new URL(configuredBase, window.location.origin);

if (
  !/^https?:$/.test(parsedBase.protocol) ||
  parsedBase.username ||
  parsedBase.password ||
  parsedBase.search ||
  parsedBase.hash ||
  configuredBase.startsWith('//') ||
  (!configuredBase.startsWith('/') && !/^https?:\/\//.test(configuredBase))
) {
  throw new Error(
    'VITE_API_BASE_URL must be an HTTP(S) Gateway URL or an absolute path.',
  );
}

export const apiBaseUrl = parsedBase.href.replace(/\/$/, '');
