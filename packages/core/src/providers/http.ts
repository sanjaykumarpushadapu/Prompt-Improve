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
