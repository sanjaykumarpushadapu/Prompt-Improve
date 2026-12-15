// Types mirror @prompt-improver/core; kept local so the browser bundle has no Node imports.
// Keep them in sync by hand whenever a core type or a server response shape changes.

/** One clarifying question from the analyze step; `defaultAnswer` is used when the user leaves it blank. */
export interface ClarifyingQuestion { id: string; question: string; defaultAnswer: string; why?: string }
/** Structured reading of the user's rough request, returned by `/api/analyze` and echoed back to `/api/improve`. */
export interface Analysis {
  taskType: string; goal: string; audience?: string; inputs: string[]; constraints: string[];
  desiredOutput?: string; missing: string[]; questions: ClarifyingQuestion[]; needsReasoning: boolean;
}
/** A single pass/fail heuristic from the offline prompt scorer, with a tip shown when it fails. */
export interface QualityCheck { id: string; label: string; passed: boolean; tip: string }
/** Offline 0–100 prompt score plus the individual checks behind it. */
export interface QualityReport { score: number; checks: QualityCheck[] }
/** Response of `/api/improve`; `id` identifies the logged run and is referenced by feedback events. */
export interface ImproveResult {
  id: string;
  input: string; target: string; analysis: Analysis; answers: Record<string, string>;
  prompt: string; notes: string[]; before: QualityReport; after: QualityReport;
}
/** Server configuration from `/api/config`: active provider/model, setup health and available targets. Never contains key values, only presence flags. */
export interface Config {
  provider: string; model: string | null; setupError: string | null;
  healthy: boolean;
  keys: { anthropic: boolean; openai: boolean };
  targets: { id: string; label: string }[];
  attachments: {
    maxFiles: number; maxFileBytes: number; maxTotalBytes: number;
    extensions: string[]; supportsImages: boolean;
  };
}
/** Transient upload payload; never persisted in browser history. */
export interface UploadAttachment { name: string; mediaType: string; data: string }
/** Engine depth: "quick" skips clarifying questions and the critique pass; "guided" and "expert" run both. */
export type Mode = "quick" | "guided" | "expert";
/** One edit made by the proofreader, classified by kind. */
export interface RephraseChange { original: string; corrected: string; type: "spelling" | "grammar" | "rephrase"; reason?: string }
/** Response of `/api/proofread` (snake_case fields match the core JSON contract). */
export interface RephraseResult {
  id: string;
  original_text: string; corrected_text: string; changes: RephraseChange[];
  metadata: { spelling_errors: string[]; grammar_issues: string[] };
  quality: RephraseQuality;
}
/** Mirrors RephraseQuality in packages/core/src/rephrase/score.ts. */
export interface RephraseQuality {
  score: number; semanticSimilarity: number; technicalFidelity: number;
  termsChecked: number; missingTerms: string[];
  clarity: { before: number; after: number };
  readingEase: { before: number; after: number };
}
/** Aggregated usage stats from `/api/stats`; rates are `null` when there is no data yet. */
export interface UsageStats {
  prompts: number; rated: number; thumbsUpRate: number | null; copied: number;
  copyWithoutEditRate: number | null; regenerated: number; avgQuestions: number | null; avgSeconds: number | null;
}
/** Feedback event tied to an improve run `id`: a thumbs rating, a copy (with any user edits) or a regenerate. */
export type Feedback =
  | { id: string; type: "rating"; value: 1 | -1; note?: string }
  | { id: string; type: "copy"; original: string; copied: string }
  | { id: string; type: "regenerate" };

/**
 * Minimal JSON fetch helper: GET when `body` is undefined, otherwise a JSON POST.
 * Throws an Error carrying the server's `error` message (or the HTTP status) on non-2xx responses.
 * Note: `signal` is only applied to POSTs, so GETs cannot be aborted.
 * @param path API path, proxied to the server by Vite in dev.
 * @param body JSON payload; omit for GET.
 * @param signal Optional abort signal so callers can cancel stale requests.
 */
async function call<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, body === undefined ? undefined : {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  // Non-JSON bodies (e.g. proxy errors) fall back to {} so the status-based message is used.
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

/** Typed client for the local API server; one method per route. Keys stay server-side. */
export const api = {
  config: () => call<Config>("/api/config"),
  analyze: (b: { input: string; mode: Mode; context?: string; attachments?: UploadAttachment[] }, signal?: AbortSignal) => call<{ analysis: Analysis }>("/api/analyze", b, signal),
  improve: (b: { input: string; mode: Mode; context?: string; attachments?: UploadAttachment[]; analysis?: Analysis; answers?: Record<string, string> }, signal?: AbortSignal) =>
    call<ImproveResult>("/api/improve", b, signal),
  /** Rewrite a generated prompt from the person's feedback; returns a new run with its own `id`. */
  revise: (b: {
    id?: string; input: string; prompt: string; feedback: string; analysis?: Analysis;
    answers?: Record<string, string>; attachments?: UploadAttachment[];
  }, signal?: AbortSignal) => call<ImproveResult>("/api/revise", b, signal),
  rephraseText: (text: string, signal?: AbortSignal) =>
    call<RephraseResult>("/api/proofread", { text, rephrase: true }, signal),
  stats: () => call<UsageStats>("/api/stats"),
  /** Fire-and-forget: feedback must never block or break the UI. */
  feedback: (b: Feedback) => { call("/api/feedback", b).catch(() => {}); },
};

/** Encode selected files only for a request; FileReader avoids large argument lists for binary data. */
export async function encodeAttachments(files: File[]): Promise<UploadAttachment[] | undefined> {
  if (!files.length) return undefined;
  return Promise.all(files.map((file) => new Promise<UploadAttachment>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read an attachment. Remove it and try again."));
    reader.onload = () => {
      if (typeof reader.result !== "string") return reject(new Error("Could not encode an attachment."));
      const extension = file.name.split(".").pop()?.toLowerCase();
      const mediaType = extension === "png" ? "image/png" : extension === "jpg" || extension === "jpeg" ? "image/jpeg"
        : extension === "webp" ? "image/webp" : file.type || "application/octet-stream";
      resolve({ name: file.name, mediaType, data: reader.result.slice(reader.result.indexOf(",") + 1) });
    };
    reader.readAsDataURL(file);
  })));
}
