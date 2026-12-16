import type { TaskType } from "../types.js";

/** Per-task-type shape of the final prompt, used by the analyze and compose system prompts. */
export interface TaskTemplate {
  label: string;
  /** Sections the final prompt should contain, in order. */
  sections: string[];
  /** Task-specific guidance for the composer. */
  guidance: string[];
  /** What to ask about when the request is vague. */
  typicalGaps: string[];
}

/**
 * One template per task type. Plain data: edit wording here rather than in engine code (and run the eval
 * before and after, since this text is sent to the model). The keys double as the list of valid task
 * types offered to the analyze step; "general" is the fallback for unknown types.
 */
export const TEMPLATES: Record<TaskType, TaskTemplate> = {
  coding: {
    label: "Write or change code",
    sections: ["Role", "Context", "Task", "Requirements", "Constraints", "Output format"],
    guidance: [
      "For changes in an existing app or repository, follow its existing language, framework, and conventions.",
      "For an existing app or repository, use its established language, framework and versions; do not add a language/framework question.",
      "List inputs, outputs and edge cases the code must handle.",
      "Ask for tests or a way to verify the code works.",
      "Say whether to return the full file, a diff, or only the changed function.",
    ],
    typicalGaps: ["required behavior", "edge cases", "expected output form"],
  },
  debugging: {
    label: "Find and fix a bug",
    sections: ["Role", "Context", "Problem", "What I tried", "Task", "Output format"],
    guidance: [
      "Include the exact error message and stack trace placeholder.",
      "Ask for the root cause first, then the fix, then how to prevent it.",
      "Ask the model to reason step by step before proposing a fix.",
    ],
    typicalGaps: ["exact error message", "expected vs actual behaviour", "environment and versions", "what was already tried"],
  },
  "paper-summary": {
    label: "Understand a research paper",
    sections: ["Role", "Source material", "Task", "Focus questions", "Output format"],
    guidance: [
      "Put the paper first inside clear delimiters, the questions after it.",
      "Ask for problem, method, key results with numbers, limitations, and relevance to the reader's goal.",
      "Ask the model to quote or cite the section that supports each claim and flag anything not in the paper.",
    ],
    typicalGaps: ["which paper (title or pasted text)", "reader's background level", "why they are reading it", "length of summary"],
  },
  "article-summary": {
    label: "Summarize an article or blog post",
    sections: ["Role", "Source material", "Task", "Output format"],
    guidance: [
      "Ask for the main argument, key points, evidence, and what is opinion vs fact.",
      "Set a length (for example 5 bullets or 150 words).",
    ],
    typicalGaps: ["the article text or link", "purpose of the summary", "length"],
  },
  "website-analysis": {
    label: "Analyze a website or page",
    sections: ["Role", "Source material", "Task", "Criteria", "Output format"],
    guidance: [
      "State what to evaluate (content, UX, SEO, accessibility, technology, pricing).",
      "Ask for findings ranked by importance with concrete recommendations.",
    ],
    typicalGaps: ["which site or page", "what aspect to evaluate", "who the analysis is for"],
  },
  "agent-task": {
    label: "Instruct an AI agent",
    sections: ["Role", "Objective", "Context", "Steps or plan", "Tools and limits", "Done when", "Report format"],
    guidance: [
      "Define a clear stopping condition (done when ...).",
      "List what the agent may and may not change, and when to ask before acting.",
      "Ask the agent to verify its work (run tests, re-read output) before reporting.",
      "Ask for a short final report of what was done and anything left open.",
    ],
    typicalGaps: ["the end goal", "what the agent is allowed to change", "how to verify success"],
  },
  writing: {
    label: "Write or edit text",
    sections: ["Role", "Context", "Task", "Audience and tone", "Constraints", "Output format"],
    guidance: ["Name the audience, tone, and length.", "Give a short example of the desired style if it is unusual."],
    typicalGaps: ["audience", "tone", "length", "key points to include"],
  },
  "data-analysis": {
    label: "Analyze data",
    sections: ["Role", "Data", "Task", "Method", "Output format"],
    guidance: [
      "Describe the data columns and size, or use a placeholder for it.",
      "State the question the analysis must answer and the decision it supports.",
      "Ask the model to state assumptions and show calculations.",
    ],
    typicalGaps: ["the data or its schema", "the question to answer", "output (table, chart, code)"],
  },
  general: {
    label: "General request",
    sections: ["Role", "Context", "Task", "Output format"],
    guidance: ["Make the goal and the desired output explicit."],
    typicalGaps: ["the goal", "the desired output"],
  },
};

/** Task types handled by an agent that can explore the repository itself. */
export const REPO_TASK_TYPES: TaskType[] = ["coding", "debugging", "agent-task"];

/**
 * Clarifying questions a coding agent answers itself by exploring the repository: where files, sections
 * or docs live, who does the work, and what depends on the code. Small models ask these despite the
 * analyze prompt, so `normalizeAnalysis` drops them for `REPO_TASK_TYPES`.
 */
export const DISCOVERABLE_QUESTIONS: RegExp[] = [
  // "Which file or section...", but not choices such as "What file format should the export use?"
  /\b(which|what)\b[^?]*\b(files?|folders?|director(y|ies)|paths?|sections?)\b(?!\s+(format|type|name|size)\b)/i,
  /\bwhere\b[^?]*\b(located|stored|found|defined|kept|lives?|resides?)\b/i,
  /\bwho\b[^?]*\b(responsible|updates?|updating|maintains?|owns?)\b/i,
  /\b(any|other)\b[^?]*\b(depend\w*|rely|relies|reference\w*)\b/i,
];
