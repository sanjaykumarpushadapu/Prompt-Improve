/**
 * POST a JSON body and parse the JSON reply. Shared by the HTTP providers.
 * @throws Error with the URL, status and the first 500 characters of the body on a non-2xx response;
 * a SyntaxError when a successful response is not JSON. Network failures propagate from `fetch`.
 */
export async function postJson(url: string, body: unknown, headers: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<any> {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${url} returned ${res.status}: ${text.slice(0, 500)}`);
  }
  return JSON.parse(text);
}
