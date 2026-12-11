// Types mirror @prompt-improver/core; kept local so the browser bundle has no Node imports.
export interface ClarifyingQuestion { id: string; question: string; defaultAnswer: string; why?: string }
export interface Analysis {
  taskType: string; goal: string; audience?: string; inputs: string[]; constraints: string[];
  desiredOutput?: string; missing: string[]; questions: ClarifyingQuestion[]; needsReasoning: boolean;
}
export interface QualityCheck { id: string; label: string; passed: boolean; tip: string }
export interface QualityReport { score: number; checks: QualityCheck[] }
export interface ImproveResult {
  id: string;
  input: string; target: string; analysis: Analysis; answers: Record<string, string>;
  prompt: string; notes: string[]; before: QualityReport; after: QualityReport;
  selfCheck?: SelfCheckResult;
}
export interface SelfCheckStep { thought: string; action: string; input: string; observation?: string }
export interface SelfCheckResult {
  prompt: string; trace: SelfCheckStep[]; stoppedBy: "finish" | "max-steps" | "repeat" | "parse-errors";
  revisions: number; before: number; after: number; rolledBack: boolean;
}
export interface Config {
  provider: string; model: string | null; setupError: string | null;
  healthy: boolean;
  keys: { anthropic: boolean; openai: boolean };
  targets: { id: string; label: string }[];
}
export type Mode = "quick" | "guided" | "expert";
export interface RephraseChange { original: string; corrected: string; type: "spelling" | "grammar" | "rephrase"; reason?: string }
export interface RephraseResult {
  id: string;
  original_text: string; corrected_text: string; changes: RephraseChange[];
  metadata: { spelling_errors: string[]; grammar_issues: string[] };
  quality: RephraseQuality;
}
/** Mirrors RephraseQuality in packages/core/src/rephraseScore.ts. */
export interface RephraseQuality {
  score: number; semanticSimilarity: number; technicalFidelity: number;
  termsChecked: number; missingTerms: string[];
  clarity: { before: number; after: number };
  readingEase: { before: number; after: number };
}
export interface UsageStats {
  prompts: number; rated: number; thumbsUpRate: number | null; copied: number;
  copyWithoutEditRate: number | null; regenerated: number; avgQuestions: number | null; avgSeconds: number | null;
}
export type Feedback =
  | { id: string; type: "rating"; value: 1 | -1; note?: string }
  | { id: string; type: "copy"; original: string; copied: string }
  | { id: string; type: "regenerate" };

async function call<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, body === undefined ? undefined : {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  config: () => call<Config>("/api/config"),
  analyze: (b: { input: string; mode: Mode; context?: string }, signal?: AbortSignal) => call<{ analysis: Analysis }>("/api/analyze", b, signal),
  improve: (b: { input: string; mode: Mode; context?: string; analysis?: Analysis; answers?: Record<string, string>; selfCheck?: boolean }, signal?: AbortSignal) =>
    call<ImproveResult>("/api/improve", b, signal),
  rephraseText: (text: string, signal?: AbortSignal) =>
    call<RephraseResult>("/api/proofread", { text, rephrase: true }, signal),
  stats: () => call<UsageStats>("/api/stats"),
  /** Fire-and-forget: feedback must never block or break the UI. */
  feedback: (b: Feedback) => { call("/api/feedback", b).catch(() => {}); },
};
