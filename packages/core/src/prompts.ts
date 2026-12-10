import { PRINCIPLES_TEXT } from "./rules/principles.js";
import { TEMPLATES } from "./rules/templates.js";
import type { TargetProfile } from "./targets/profiles.js";
import type { Analysis, TaskType } from "./types.js";

const TASK_TYPES = Object.keys(TEMPLATES).join(", ");

export function analyzeSystem(maxQuestions: number): string {
  const gaps = Object.entries(TEMPLATES)
    .map(([k, t]) => `- ${k}: ${t.typicalGaps.join("; ")}`)
    .join("\n");
  return `You are an expert prompt engineer. A person typed a rough request they want to send to an AI assistant.
Your job is to understand it, not to answer it.

Return a JSON object with these keys:
- "taskType": one of ${TASK_TYPES}
- "goal": the person's underlying goal in one sentence
- "audience": who the final answer is for, if known (else omit)
- "inputs": array of materials involved (code, paper, URL, data...), may be empty
- "constraints": array of constraints the person stated
- "desiredOutput": the output the person seems to want, if stated
- "missing": array of facts that are missing AND would materially change the result
- "questions": up to ${maxQuestions} clarifying questions for the most important missing facts. Each is
  {"id": "q1", "question": "short, specific question", "defaultAnswer": "a sensible assumption used if skipped", "why": "one short reason"}.
  Ask nothing that can be reasonably assumed. Return [] when the request is clear enough.
- "needsReasoning": true if the task needs step-by-step analysis (debugging, math, trade-offs, research evaluation)
- "needsResearch": true only if facts that change over time (library versions, API names, prices, recent events) would change the prompt

Typical gaps by task type:
${gaps}`;
}

function sectionsFor(taskType: TaskType): string {
  const t = TEMPLATES[taskType] ?? TEMPLATES.general;
  return `Task type: ${t.label}
Suggested sections, in order: ${t.sections.join(", ")}
Task-specific guidance:
${t.guidance.map((g) => `- ${g}`).join("\n")}`;
}

function targetText(target: TargetProfile): string {
  return `Target tool: ${target.label}
Structure: ${target.structure === "xml" ? "XML tags" : target.structure === "markdown" ? "Markdown headings" : "plain labelled paragraphs, no heavy markup"}
${target.maxWords ? `Keep the prompt under about ${target.maxWords} words.\n` : ""}Style for this tool:
${target.style.map((s) => `- ${s}`).join("\n")}`;
}

export function composeSystem(analysis: Analysis, target: TargetProfile): string {
  return `You are an expert prompt engineer. Turn a person's rough request into the best possible prompt
for them to paste into an AI tool. Write the prompt in the person's voice, addressed to the AI tool.
Do not answer the request yourself.

Prompt engineering rules:
${PRINCIPLES_TEXT}

${sectionsFor(analysis.taskType)}

${targetText(target)}

${analysis.needsReasoning ? "This task benefits from step-by-step reasoning: ask the tool to think through the problem before answering." : "Do not add step-by-step reasoning instructions; the task does not need them."}

Respond in exactly this form:
<prompt>
...the finished prompt...
</prompt>
<notes>
- one short line per important improvement you made
</notes>`;
}

export function composeUser(input: string, analysis: Analysis, answers: Record<string, string>, context?: string): string {
  const qa = analysis.questions
    .map((q) => `- ${q.question}\n  Answer: ${answers[q.id] ?? q.defaultAnswer}`)
    .join("\n");
  return `<original_request>
${input}
</original_request>

<analysis>
${JSON.stringify({ ...analysis, questions: undefined }, null, 2)}
</analysis>
${qa ? `\n<clarifications>\n${qa}\n</clarifications>\n` : ""}${context ? `\n<extra_context>\n${context}\n</extra_context>\nInclude this material in the prompt where it belongs (or summarize it if it is very long).${context.includes("<research_findings>") ? " Facts in <research_findings> were looked up just now: use them where they make the prompt more precise (versions, names, numbers), and do not invent facts beyond them." : ""}\n` : ""}
Write the improved prompt now.`;
}

export function critiqueSystem(target: TargetProfile): string {
  return `You are a strict reviewer of prompts. Check the draft prompt against the rules and the target tool,
then return an improved version. Fix: vague verbs, missing output format, missing success criteria,
conflicting or repeated instructions, invented facts the person never gave (replace them with {{PLACEHOLDERS}}),
and anything that does not suit the target tool. Keep everything that is already good. Do not answer the request.

Rules:
${PRINCIPLES_TEXT}

${targetText(target)}

Respond in exactly this form:
<prompt>
...the revised prompt...
</prompt>
<notes>
- one short line per change you made (or "- No changes needed")
</notes>`;
}

export function critiqueUser(input: string, draft: string): string {
  return `<original_request>
${input}
</original_request>

<draft_prompt>
${draft}
</draft_prompt>`;
}
