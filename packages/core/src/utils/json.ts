/**
 * Extract and parse the first JSON object from a model response.
 * Tolerates a ```json fence and chatter around the object by taking the span from the first "{" to the last "}".
 * @throws Error when no object is found, or a SyntaxError when the extracted span is not valid JSON.
 */
export function parseJsonObject<T = unknown>(text: string): T {
  // Prefer the contents of a code fence when the model wrapped its answer in one.
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new Error(`Model did not return JSON. Response started with: ${text.slice(0, 120)}`);
  }
  return JSON.parse(candidate.slice(start, end + 1)) as T;
}
