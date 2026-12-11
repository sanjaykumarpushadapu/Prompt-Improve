import type { SelfCheckResult } from "./agent/react.js";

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

export type TargetId =
  | "claude"
  | "chatgpt"
  | "codex"
  | "claude-code"
  | "github-copilot"
  | "m365-copilot"
  | "local"
  | "generic";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** Reasoning effort levels a provider may support (Copilot CLI `--reasoning-effort`). */
export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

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

/** A model backend that powers the engine (Claude, OpenAI, Ollama, ...). */
export interface Provider {
  readonly name: string;
  complete(req: CompletionRequest): Promise<string>;
}

export interface ClarifyingQuestion {
  id: string;
  question: string;
  /** Used when the person skips the question. */
  defaultAnswer: string;
  why?: string;
}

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

export interface QualityCheck {
  id: string;
  label: string;
  passed: boolean;
  tip: string;
}

export interface QualityReport {
  score: number; // 0..100
  checks: QualityCheck[];
}

export type Mode = "quick" | "guided" | "expert";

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
  onStep?: (step: PipelineStep, detail?: string) => void;
  /** Reuse an analysis from an earlier analyze() call (skips the analyze step). */
  analysis?: Analysis;
  /** Answers to the analysis questions, keyed by question id (used with `analysis`). */
  answers?: Record<string, string>;
  /**
   * After compose and critique, run a ReAct self-check loop: the model checks the draft with
   * offline tools (quality score, target fit, placeholders), revises, and re-checks.
   */
  selfCheck?: boolean | SelfCheckSettings;
  /** Extra rules learned from feedback (the active instruction version), appended to the compose instructions. */
  guidance?: string;
  /** Good past request -> prompt pairs, shown to the writer as style examples (or a picker given the analysis). */
  examples?: FewShotExample[] | ((analysis: Analysis) => FewShotExample[]);
}

export interface FewShotExample {
  id: string;
  input: string;
  prompt: string;
  target: TargetId;
  taskType: string;
}

export interface SelfCheckSettings {
  /** Tool calls plus revisions (default 6). */
  maxSteps?: number;
  /** Default 3. */
  maxRevisions?: number;
}

export type PipelineStep = "analyze" | "clarify" | "compose" | "critique" | "self-check" | "adapt" | "done";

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
  /** Present when the self-check loop ran. */
  selfCheck?: SelfCheckResult;
}
