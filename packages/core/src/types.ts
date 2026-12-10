import type { ReActResult } from "./agent/react.js";
import type { ToolRegistry } from "./agent/tools.js";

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

export interface CompletionRequest {
  system: string;
  messages: ChatMessage[];
  /** Ask the provider for a JSON object response when it supports it. */
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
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
  /** True if looking up current facts (versions, APIs, numbers) would change the prompt. */
  needsResearch: boolean;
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
   * Run a ReAct research step before composing. `true` uses the default tools.
   * "auto" researches only when the analysis says needsResearch.
   */
  research?: boolean | "auto" | ResearchOptions;
}

export interface ResearchOptions {
  tools?: ToolRegistry;
  maxSteps?: number;
  /** Research only when the analysis says needsResearch. */
  auto?: boolean;
}

export type PipelineStep = "analyze" | "clarify" | "research" | "compose" | "critique" | "adapt" | "done";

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
  /** Present when the research step ran. */
  research?: ReActResult;
}
