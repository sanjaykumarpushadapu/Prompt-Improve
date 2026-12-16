/**
 * Prompt engineering rules the composer and critic apply.
 * Kept as plain data so they can be edited without touching engine code.
 */
export const PRINCIPLES: string[] = [
  "Give the model a clear role and explain why the task matters, so it can make sensible judgment calls.",
  "Separate context, task, constraints and output format into clearly labelled sections.",
  "State the goal and the success criteria explicitly: what does a great answer look like?",
  "Specify the exact output shape (bullets, table, JSON schema, code only, word count).",
  "Put long source material (a paper, an article, a web page, code) before the question, and refer to it by its label.",
  "Tell the model what to do when information is missing or uncertain, instead of letting it guess or invent facts.",
  "For a coding agent working in an existing repository, keep any paths the person supplied and have the agent find relevant code, configuration, and documentation itself. Do not guess paths or use placeholders for details it can discover.",
  "Ask for step-by-step reasoning only when the task needs analysis, debugging, math or trade-offs.",
  "Include one or two short examples when the desired format or style is unusual.",
  "Use positive, direct instructions (say what to do, not only what to avoid).",
  "Keep the prompt as short as the task allows: no filler, no flattery, no repeated instructions.",
  "Use placeholders like {{PASTE_PAPER_HERE}} for material the person still has to paste in.",
];

/** The principles as a numbered list, ready to embed in the compose and critique system prompts. */
export const PRINCIPLES_TEXT = PRINCIPLES.map((p, i) => `${i + 1}. ${p}`).join("\n");
