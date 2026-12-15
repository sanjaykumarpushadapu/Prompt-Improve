/** Kind of request; selects the per-task template in `rules/templates.ts`. Unknown values become "general". */
export type TaskType =
  | "coding"
  | "debugging"
  | "paper-summary"
  | "article-summary"
  | "website-analysis"
  | "agent-task"
  | "writing"
  | "data-analysis"
  | "general";

/** AI tool the final prompt is shaped for; each id has a profile in `targets/profiles.ts`. */
export type TargetId =
  | "claude"
  | "chatgpt"
  | "codex"
  | "claude-code"
  | "github-copilot"
  | "m365-copilot"
  | "local"
  | "generic";

/** One conversation turn sent to a provider. The system prompt travels separately in `CompletionRequest`. */
export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  images?: ImageAttachment[];
}

/** Validated image bytes, encoded without a data-URL prefix. */
export interface ImageAttachment {
  kind: "image";
  name: string;
  mediaType: "image/png" | "image/jpeg" | "image/webp";
  data: string;
}

/** Extracted attachment context; raw documents never reach the engine. */
export type Attachment = ImageAttachment | { kind: "text"; name: string; text: string };

/** Reasoning effort levels a provider may support (Copilot CLI `--reasoning-effort`). */
export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
/** One of `REASONING_EFFORTS`. */
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** Provider-agnostic request for a single model completion. */
export interface CompletionRequest {
  system: string;
  messages: ChatMessage[];
  /** Ask the provider for a JSON object response when it supports it. */
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  /** Reasoning effort for this call; overrides the provider default. Providers without support ignore it. */
  effort?: ReasoningEffort;
}

/** A model backend that powers the engine (Claude, OpenAI, Ollama, ...). `complete` returns the raw reply text. */
export interface Provider {
  readonly name: string;
  /** Transport capability only; the selected model must also support vision. */
  readonly supportsImages?: boolean;
  complete(req: CompletionRequest): Promise<string>;
}

/** A question the engine asks when the request is vague; always carries a default so it can be skipped. */
export interface ClarifyingQuestion {
  id: string;
  question: string;
  /** Used when the person skips the question. */
  defaultAnswer: string;
  why?: string;
}

/** Structured reading of the request produced by the analyze step (see `normalizeAnalysis`). */
export interface Analysis {
  taskType: TaskType;
  goal: string;
  audience?: string;
  inputs: string[];
  constraints: string[];
  desiredOutput?: string;
  /** Facts that would change the prompt if known. */
  missing: string[];
  questions: ClarifyingQuestion[];
  needsReasoning: boolean;
}

/** One heuristic check from the offline scorer, with a tip shown when it fails. */
export interface QualityCheck {
  id: string;
  label: string;
  passed: boolean;
  tip: string;
}

/** Offline prompt score (see `scorePrompt`) with the individual checks behind it. */
export interface QualityReport {
  score: number; // 0..100
  checks: QualityCheck[];
}

/** quick: no questions, no critique; guided (default): questions + critique; expert: same pipeline as guided. */
export type Mode = "quick" | "guided" | "expert";

/** Options for `PromptEngine.improve`. All are optional; defaults give the guided flow for the generic target. */
export interface ImproveOptions {
  target?: TargetId;
  mode?: Mode;
  /** Max clarifying questions to ask in guided/expert mode. */
  maxQuestions?: number;
  /**
   * Called with clarifying questions. Return answers keyed by question id.
   * Missing or empty answers fall back to each question's default.
   */
  askQuestions?: (questions: ClarifyingQuestion[], analysis: Analysis) => Promise<Record<string, string>>;
  /** Skip the critique/refine pass (faster, one less model call). */
  skipCritique?: boolean;
  /** Optional extra context such as page text or a code snippet. */
  context?: string;
  /** Validated, in-memory evidence to use in all model steps. */
  attachments?: Attachment[];
  onStep?: (step: PipelineStep, detail?: string) => void;
  /** Reuse an analysis from an earlier analyze() call (skips the analyze step). */
  analysis?: Analysis;
  /** Answers to the analysis questions, keyed by question id (used with `analysis`). */
  answers?: Record<string, string>;
  /** Extra rules learned from feedback (the active instruction version), appended to the compose instructions. */
  guidance?: string;
  /** Good past request -> prompt pairs, shown to the writer as style examples (or a picker given the analysis). */
  examples?: FewShotExample[] | ((analysis: Analysis) => FewShotExample[]);
}

/** Options for `PromptEngine.revise`: everything is optional; the analysis and answers are echoed into the result. */
export interface ReviseOptions {
  target?: TargetId;
  /** Analysis of the original request (from the earlier improve run). */
  analysis?: Analysis;
  /** Answers given to the clarifying questions of the earlier run. */
  answers?: Record<string, string>;
  /** Optional extra context such as page text or a code snippet. */
  context?: string;
  /** Validated, in-memory evidence, the same files used for the earlier run. */
  attachments?: Attachment[];
  /** Extra rules learned from feedback (the active instruction version). */
  guidance?: string;
}

/** A past request and the prompt made from it, used as a style example for the compose step. */
export interface FewShotExample {
  id: string;
  input: string;
  prompt: string;
  target: TargetId;
  taskType: string;
}

/** Progress events reported through `ImproveOptions.onStep`, in pipeline order. */
export type PipelineStep = "analyze" | "clarify" | "compose" | "critique" | "adapt" | "done";

/** Everything `PromptEngine.improve` produced: the final prompt plus analysis, answers, notes and before/after scores. */
export interface ImproveResult {
  input: string;
  target: TargetId;
  analysis: Analysis;
  answers: Record<string, string>;
  prompt: string;
  /** Short notes on what the engine changed and why. */
  notes: string[];
  before: QualityReport;
  after: QualityReport;
  /** Few-shot examples the writer was shown. */
  examples?: FewShotExample[];
}
