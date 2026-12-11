import { PromptEngine } from "./engine.js";
import { parseJsonObject } from "./json.js";
import { TARGETS } from "./targets/profiles.js";
import type { ImproveOptions, Provider, TargetId } from "./types.js";

/** One regression case from `evals/cases.json`: a rough request and the tool it targets. */
export interface EvalCase {
  id: string;
  input: string;
  target: TargetId;
  /** What a good prompt for this case must contain or avoid. Shown to the judge. */
  expect?: string;
}

/**
 * Criteria the eval judge scores (1-5 each). The descriptions are inserted verbatim into the
 * judge's system prompt, so editing them changes scores and makes runs incomparable.
 */
export const RUBRIC = {
  intent: "Captures what the person actually wants; does not change or narrow their goal.",
  completeness: "Has the parts this task needs (context, task, constraints, output format, success criteria) without padding.",
  target_fit: "Suits the target tool (structure, length, style).",
  faithful: "Invents no facts the person did not give; uses {{PLACEHOLDERS}} for missing material.",
  usable: "Could be pasted and used as is, after filling placeholders; clear and not bloated.",
} as const;

/** Name of one rubric criterion. */
export type Criterion = keyof typeof RUBRIC;
/** The judge's verdict on one prompt: per-criterion scores, a 0-100 total and its main criticism. */
export interface Judgement {
  scores: Record<Criterion, number>; // 1..5 each
  total: number; // 0..100
  comment: string;
}

/** Criterion names in a fixed order, used for the prompt, parsing and averaging. */
const CRITERIA = Object.keys(RUBRIC) as Criterion[];

/** System prompt for the eval judge, built from `RUBRIC` and asking for a JSON reply. */
function judgeSystem(): string {
  return `You are a strict, fair judge of prompts written for AI tools. You score one improved prompt against
the person's original request. Do not reward length for its own sake; a short prompt that does the job scores well.

Score each criterion from 1 (poor) to 5 (excellent):
${CRITERIA.map((c) => `- ${c}: ${RUBRIC[c]}`).join("\n")}

Return a JSON object: {"scores": {${CRITERIA.map((c) => `"${c}": n`).join(", ")}}, "comment": "one sentence on the biggest weakness"}`;
}

/**
 * Ask the judge model to score one improved prompt against its case (one model call).
 * The request, target label, optional expectations and prompt are sent as tagged data.
 * Missing or non-numeric scores count as 1 so a malformed reply never inflates results.
 * @throws When the model call fails or the reply contains no parseable JSON object.
 */
export async function judgePrompt(judge: Provider, c: EvalCase, prompt: string): Promise<Judgement> {
  const text = await judge.complete({
    system: judgeSystem(),
    messages: [
      {
        role: "user",
        content: `<original_request>\n${c.input}\n</original_request>\n<target_tool>${TARGETS[c.target]?.label ?? c.target}</target_tool>\n${c.expect ? `<what_good_looks_like>\n${c.expect}\n</what_good_looks_like>\n` : ""}<improved_prompt>\n${prompt}\n</improved_prompt>`,
      },
    ],
    json: true,
    maxTokens: 600,
  });
  const raw = parseJsonObject<{ scores?: Record<string, unknown>; comment?: unknown }>(text);
  // Clamp each score to an integer 1..5; anything unusable falls back to the lowest score.
  const scores = {} as Record<Criterion, number>;
  for (const k of CRITERIA) {
    const n = Number(raw.scores?.[k]);
    scores[k] = Number.isFinite(n) ? Math.min(5, Math.max(1, Math.round(n))) : 1;
  }
  // Map the 1..5 mean onto 0..100 so a straight-1 prompt scores 0 and a straight-5 prompt scores 100.
  const mean = CRITERIA.reduce((s, k) => s + scores[k], 0) / CRITERIA.length;
  return { scores, total: Math.round(((mean - 1) / 4) * 100), comment: typeof raw.comment === "string" ? raw.comment : "" };
}

/** Outcome of one eval case: the judged prompt, or the error that stopped it. */
export interface CaseResult {
  id: string;
  target: TargetId;
  prompt?: string;
  judgement?: Judgement;
  heuristic?: number;
  error?: string;
  seconds: number;
  /** Steps (tool calls plus revisions) of the self-check loop, when it ran. */
  selfCheckSteps?: number;
}

/** Aggregate scores for an eval run; averages are null when no case produced a value. */
export interface EvalSummary {
  cases: number;
  failed: number;
  avgTotal: number | null;
  byCriterion: Record<Criterion, number | null>;
  /** Average self-check steps per case, when self-check ran. */
  avgSelfCheckSteps: number | null;
}

/**
 * Average the judged cases of a run. Failed cases are counted in `failed` but excluded from
 * the score averages; self-check steps are averaged over cases where the loop ran.
 */
export function summarizeEval(results: CaseResult[]): EvalSummary {
  const ok = results.filter((r) => r.judgement);
  // Mean rounded to 2 decimals, or null for an empty list so "no data" is not shown as 0.
  const mean = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);
  const byCriterion = {} as Record<Criterion, number | null>;
  for (const k of CRITERIA) byCriterion[k] = mean(ok.map((r) => r.judgement!.scores[k]));
  return { cases: results.length, failed: results.length - ok.length, avgTotal: mean(ok.map((r) => r.judgement!.total)), byCriterion,
    avgSelfCheckSteps: mean(results.filter((r) => r.selfCheckSteps !== undefined).map((r) => r.selfCheckSteps!)) };
}

/**
 * Run every case through the engine (clarifying questions answered with their defaults),
 * then have the judge score the result. Runs `concurrency` cases at a time (default 2).
 * Each case costs the engine's pipeline calls plus one judge call. A failing case is recorded
 * with its error instead of aborting the run; results keep the order of `cases`.
 */
export async function runEval(
  engineProvider: Provider,
  judge: Provider,
  cases: EvalCase[],
  opts: {
    concurrency?: number;
    onResult?: (r: CaseResult, done: number) => void;
    /** Passed to engine.improve, to compare runs with and without the self-check loop. */
    selfCheck?: ImproveOptions["selfCheck"];
  } = {},
): Promise<CaseResult[]> {
  const engine = new PromptEngine(engineProvider);
  const results: CaseResult[] = new Array(cases.length);
  // Shared cursor for the worker pool. Safe without locks: JS is single-threaded and `next++`
  // runs synchronously before any await.
  let next = 0;
  let done = 0;
  /** Pull cases off the shared cursor until none are left, storing each result at its index. */
  async function worker() {
    while (next < cases.length) {
      const i = next++;
      const c = cases[i];
      const t = Date.now();
      let r: CaseResult;
      try {
        // Guided mode without answers: clarifying questions fall back to their default answers.
        const out = await engine.improve(c.input, { target: c.target, mode: "guided", selfCheck: opts.selfCheck });
        const judgement = await judgePrompt(judge, c, out.prompt);
        r = {
          id: c.id, target: c.target, prompt: out.prompt, judgement, heuristic: out.after.score, seconds: (Date.now() - t) / 1000,
          ...(out.selfCheck ? { selfCheckSteps: out.selfCheck.trace.length } : {}),
        };
      } catch (e: any) {
        // Engine or judge failure: keep going so one bad case does not lose the whole run.
        r = { id: c.id, target: c.target, error: e?.message ?? String(e), seconds: (Date.now() - t) / 1000 };
      }
      results[i] = r;
      opts.onResult?.(r, ++done);
    }
  }
  // At least one worker, never more workers than cases.
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 2, cases.length)) }, worker));
  return results;
}
