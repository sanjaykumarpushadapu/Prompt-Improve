// Types mirror @prompt-improver/core; kept local so the browser bundle has no Node imports.
export interface ClarifyingQuestion { id: string; question: string; defaultAnswer: string; why?: string }
export interface Analysis {
  taskType: string; goal: string; audience?: string; inputs: string[]; constraints: string[];
  desiredOutput?: string; missing: string[]; questions: ClarifyingQuestion[]; needsReasoning: boolean;
}
export interface QualityCheck { id: string; label: string; passed: boolean; tip: string }
export interface QualityReport { score: number; checks: QualityCheck[] }
export interface ImproveResult {
  input: string; target: string; analysis: Analysis; answers: Record<string, string>;
  prompt: string; notes: string[]; before: QualityReport; after: QualityReport;
}
export interface Config {
  provider: string; model: string | null; setupError: string | null;
  keys: { anthropic: boolean; openai: boolean };
  targets: { id: string; label: string }[];
}
export type Mode = "quick" | "guided" | "expert";

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? undefined : {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  config: () => call<Config>("/api/config"),
  analyze: (b: { input: string; mode: Mode; context?: string; provider?: string }) => call<{ analysis: Analysis }>("/api/analyze", b),
  improve: (b: { input: string; mode: Mode; target: string; context?: string; provider?: string; analysis?: Analysis; answers?: Record<string, string> }) =>
    call<ImproveResult>("/api/improve", b),
};
