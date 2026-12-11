import type { TargetId } from "../types.js";

/** How the final prompt is shaped for one target tool (structure, style rules, optional length limit). */
export interface TargetProfile {
  id: TargetId;
  label: string;
  /** Instructions for shaping the final prompt for this tool. */
  style: string[];
  /** How sections are delimited. */
  structure: "xml" | "markdown" | "plain";
  /** Rough upper bound on prompt length in words (soft). */
  maxWords?: number;
}

/**
 * Profiles for every supported target tool, keyed by id. Plain data read by the compose/critique prompts
 * and the self-check `check_target` tool. Targets with `maxWords` (chat-style tools and small local models)
 * get a length warning in the adapt step; agents and general chat tools have no limit.
 */
export const TARGETS: Record<TargetId, TargetProfile> = {
  claude: {
    id: "claude",
    label: "Claude (claude.ai or API)",
    structure: "xml",
    style: [
      "Wrap each section in descriptive XML tags such as <context>, <task>, <constraints>, <output_format>.",
      "Place long documents first inside <document> tags, with the instructions and question after them.",
      "Be explicit about the desired depth and format; Claude follows instructions precisely.",
    ],
  },
  chatgpt: {
    id: "chatgpt",
    label: "ChatGPT / OpenAI models",
    structure: "markdown",
    style: [
      "Use Markdown headings (## Role, ## Task, ...) and numbered steps.",
      "Open with a one-line role statement.",
      "Delimit pasted material with triple quotes or a fenced block.",
    ],
  },
  codex: {
    id: "codex",
    label: "OpenAI Codex (coding agent)",
    structure: "markdown",
    style: [
      "Write it as a task for an autonomous coding agent working in a repository.",
      "Name files, modules or functions to touch, and list what must NOT change.",
      "State acceptance criteria and the commands to run tests, lint and type checks.",
      "Ask for a short summary of changes at the end.",
    ],
  },
  "claude-code": {
    id: "claude-code",
    label: "Claude Code (coding agent)",
    structure: "markdown",
    style: [
      "Write it as a task for an agent working in a repository with a terminal.",
      "Give the goal, relevant files, constraints, and how to verify (tests, build).",
      "Ask it to explore the relevant code first and to keep changes minimal and focused.",
    ],
  },
  "github-copilot": {
    id: "github-copilot",
    label: "GitHub Copilot Chat",
    structure: "plain",
    maxWords: 150,
    style: [
      "Keep it short and code-focused; Copilot works best with concise, specific asks.",
      "Reference the file, function or selection explicitly (for example #file or the selected code).",
      "Name language, framework and expected output (code only, or code plus explanation).",
    ],
  },
  "m365-copilot": {
    id: "m365-copilot",
    label: "Microsoft 365 Copilot",
    structure: "plain",
    maxWords: 200,
    style: [
      "Use the Goal, Context, Source, Expectations pattern in plain business language.",
      "Name the source explicitly (a file, email thread, meeting or chat) when relevant.",
      "State the format of the result (email draft, table, bullet summary, slide outline).",
    ],
  },
  local: {
    id: "local",
    label: "Local model (Ollama: Llama, Qwen, Mistral...)",
    structure: "markdown",
    maxWords: 300,
    style: [
      "Smaller models need short, explicit, literal instructions; avoid nested or conditional instructions.",
      "Include one short example of the expected output.",
      "Repeat the output format at the very end of the prompt.",
    ],
  },
  generic: {
    id: "generic",
    label: "Any AI tool",
    structure: "markdown",
    style: ["Use portable Markdown headings that work in any chat tool."],
  },
};

/** All target ids, in profile order (for validation and UI lists). */
export const TARGET_IDS = Object.keys(TARGETS) as TargetId[];

/**
 * Type guard for untrusted input such as request bodies. Checks the id list rather than `value in TARGETS`
 * so inherited object keys like "toString" are rejected.
 */
export function isTargetId(value: string): value is TargetId {
  return (TARGET_IDS as string[]).includes(value);
}
