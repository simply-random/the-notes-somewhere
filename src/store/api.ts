/**
 * A JSON request to the notes server: GET without a body, POST with one.
 * Throws an Error with a message for people when it fails.
 */
export async function api<T>(path: string, body?: unknown, what = 'This'): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error(`${what} needs the connection to the notes server. Connect and try again.`);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `The server answered ${res.status}.`);
  return data as T;
}
