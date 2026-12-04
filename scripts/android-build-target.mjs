/**
 * Decide which kind of standalone APK a Gateway origin may produce.
 *
 * The origin is compiled into the JavaScript bundle, so it is the one input
 * that separates a LAN testing build from a build other people install:
 *
 * - `http://<IPv4>[:port]` is the local stack reached from a phone on the same
 *   network. Only this target may enable Android cleartext traffic.
 * - `https://<host>[:port]` is a deployed Gateway. The build keeps cleartext
 *   disabled, so a distributed APK can never talk to a backend without TLS.
 *
 * Everything else is rejected: an HTTP host name would need cleartext for a
 * destination that is not provably local, and credentials, paths, queries or
 * fragments would be published inside the APK. Neither target selects a
 * signing key; both are signed with the debug key of the generated project.
 */
const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;

export const INVALID_ORIGIN =
  'A credential-free Gateway origin is required: http://<IPv4>[:port] for local testing or https://<host>[:port] for a deployed Gateway.';

export function resolveAndroidBuildTarget(value) {
  let endpoint;
  try {
    endpoint = new URL(value ?? '');
  } catch {
    throw new Error(INVALID_ORIGIN);
  }
  const bare =
    !endpoint.username &&
    !endpoint.password &&
    !endpoint.search &&
    !endpoint.hash &&
    endpoint.pathname === '/';
  if (bare && endpoint.protocol === 'http:' && IPV4.test(endpoint.hostname)) {
    return { origin: endpoint.origin, cleartext: true };
  }
  if (bare && endpoint.protocol === 'https:' && endpoint.hostname) {
    return { origin: endpoint.origin, cleartext: false };
  }
  throw new Error(INVALID_ORIGIN);
}
