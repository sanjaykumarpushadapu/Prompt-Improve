import type { QualityCheck, QualityReport } from "./types.js";

/** One weighted heuristic check: `test` gets the prompt text and its word count. */
interface Rule {
  id: string;
  label: string;
  weight: number;
  tip: string;
  test: (text: string, words: number) => boolean;
}

/** Build a rule test from a regex; the word count is ignored. */
const has = (re: RegExp) => (t: string) => re.test(t);

/**
 * The scoring rules. Weights sum to 100, with output format weighted highest (20).
 * Each test accepts either an explicit section (XML tag or Markdown heading) or typical wording,
 * so prompts in any target structure can pass.
 */
const RULES: Rule[] = [
  {
    id: "role",
    label: "Gives the model a role",
    weight: 10,
    tip: "Start with who the model should be, e.g. 'You are a senior Python engineer'.",
    test: has(/\byou are\b|\bact as\b|<role>|#+\s*role\b|\brole:/i),
  },
  {
    id: "context",
    label: "Provides context",
    weight: 15,
    tip: "Explain the background and why you need this.",
    test: has(/<context>|#+\s*context\b|\bcontext:|\bbackground\b|\bI am (working|building|reading)\b|\bmy (project|goal)\b/i),
  },
  {
    id: "task",
    label: "States a clear task",
    weight: 15,
    tip: "Say exactly what you want done, with a strong verb.",
    test: has(/<task>|#+\s*(task|objective|goal)\b|\b(task|objective|goal):|\b(write|explain|summari[sz]e|fix|refactor|create|build|analy[sz]e|compare|review|generate|implement|debug|list)\b/i),
  },
  {
    id: "constraints",
    label: "Sets constraints or requirements",
    weight: 15,
    tip: "Add limits: language, length, what to avoid, what must not change.",
    test: has(/<constraints>|<requirements>|#+\s*(constraints|requirements|rules)\b|\b(must|should not|do not|don't|avoid|only|at most|no more than|limit)\b/i),
  },
  {
    id: "format",
    label: "Specifies the output format",
    weight: 20,
    tip: "Describe the shape of the answer: bullets, table, JSON, code only, word count.",
    test: has(/<output_format>|#+\s*(output|format|response format)\b|\b(output|format|respond|return)\b.{0,40}\b(as|in|with)\b|\b(bullet|table|json|markdown|numbered list|\d+\s*words)\b/i),
  },
  {
    id: "success",
    label: "Defines success or verification",
    weight: 10,
    tip: "Say what a great answer looks like, or how to check it (tests, criteria).",
    test: has(/\b(success|acceptance|criteria|done when|verify|tests?\b|make sure|ensure)\b/i),
  },
  {
    id: "uncertainty",
    label: "Handles missing information",
    weight: 5,
    tip: "Tell the model what to do if something is unclear (ask, or state assumptions).",
    test: has(/\b(if (you are )?(unsure|uncertain|unclear)|if .{0,30}missing|state (your )?assumptions|ask (me )?(for|before)|don't (guess|invent)|do not (guess|invent))\b/i),
  },
  {
    id: "length",
    label: "Has enough detail",
    weight: 10,
    tip: "A one-line request rarely gets a great answer; add the details above.",
    test: (_t, words) => words >= 25,
  },
];

/**
 * Fast, offline heuristic score of a prompt. Not a substitute for a model review.
 * Pure regex checks, no model calls, so it is cheap enough to run on every request and inside the self-check loop.
 * @returns A 0–100 score (weighted share of passed checks) and every check with its pass state and tip.
 */
export function scorePrompt(text: string): QualityReport {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  // Normalise by the weight total so the score stays 0–100 even if weights are retuned.
  const total = RULES.reduce((s, r) => s + r.weight, 0);
  let got = 0;
  const checks: QualityCheck[] = RULES.map((r) => {
    const passed = r.test(text, words);
    if (passed) got += r.weight;
    return { id: r.id, label: r.label, passed, tip: r.tip };
  });
  return { score: Math.round((got / total) * 100), checks };
}
