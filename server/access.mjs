// There is no sign-in: whoever can open the app can read and change every note. These checks keep other
// websites, open in the same browser, from using that access.
import { isIP } from 'node:net';
import { hostname } from 'node:os';

/**
 * Returns a function that tells whether a request comes from the app itself:
 * - It must be addressed to an IP address, "localhost", this computer's name or a name in ALLOWED_HOSTS.
 *   Otherwise a website could point a name of its own at this server (DNS rebinding).
 * - Its Origin, which browsers send with WebSockets and writes, must be this same server.
 */
export function createGuard(allowedHosts = '') {
  const own = hostname().toLowerCase();
  const names = new Set(['localhost', own, `${own}.local`, ...allowedHosts.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)]);
  return (req) => {
    let host;
    try {
      host = new URL(`http://${req.headers.host}`);
    } catch {
      return false;
    }
    if (!names.has(host.hostname) && !isIP(host.hostname.replace(/^\[|\]$/g, ''))) return false;
    const { origin } = req.headers;
    if (!origin) return req.headers['sec-fetch-site'] !== 'cross-site' || req.method === 'GET';
    try {
      return new URL(origin).host === new URL(`${new URL(origin).protocol}//${req.headers.host}`).host;
    } catch {
      return false;
    }
  };
}
