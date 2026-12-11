import type { FewShotExample, TargetId } from "../types.js";
import { goldText, isHeldOut, type HistoryRecord } from "./history.js";

export interface FewShotOptions {
  target: TargetId;
  taskType?: string;
  /** The request being improved, so it is never its own example. */
  input?: string;
  max?: number;
  /** Rough token budget for all examples together (chars / 4). */
  budgetTokens?: number;
}

const tokens = (s: string) => Math.ceil(s.length / 4);
const wordSet = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? []);
function similarity(a: string, b: string): number {
  const A = wordSet(a), B = wordSet(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}

/**
 * Quality signal for a past run, or null if it must not be an example.
 * The person's own edit is the strongest signal, then thumbs up, then copied as is, then a high rubric score.
 */
export function exampleQuality(r: HistoryRecord): number | null {
  if (r.rating === -1) return null;
  const edited = Boolean(r.editedText && (r.editRatio ?? 0) >= 0.02);
  const good = edited || r.rating === 1 || r.accepted || (r.rubric?.mean ?? 0) >= 4;
  if (!good) return null;
  if (r.rubric && r.rubric.mean < 3 && !edited) return null;
  return (edited ? 3 : 0) + (r.rating === 1 ? 2 : 0) + (r.accepted ? 1 : 0) + (r.rubric ? r.rubric.mean - 3 : 0);
}

/**
 * Pick a few good, relevant and varied examples from history, within a token budget.
 * Held-out runs are never used, so version comparisons stay fair.
 */
export function selectExamples(history: HistoryRecord[], opts: FewShotOptions): FewShotExample[] {
  const max = opts.max ?? 3;
  const budget = opts.budgetTokens ?? 1500;
  const ranked = history
    .filter((r) => !isHeldOut(r.id) && (!opts.input || r.input.trim() !== opts.input.trim()))
    .map((r) => ({ r, q: exampleQuality(r) }))
    .filter((x): x is { r: HistoryRecord; q: number } => x.q !== null)
    .map(({ r, q }) => ({
      r,
      score: q + (r.target === opts.target ? 2 : 0) + (opts.taskType && r.taskType === opts.taskType ? 2 : 0),
    }))
    .sort((a, b) => b.score - a.score || b.r.at.localeCompare(a.r.at));

  const picked: FewShotExample[] = [];
  const kinds = new Set<string>();
  let used = 0;
  // Two passes: first only new (target, task type) kinds for variety, then fill remaining slots.
  for (const pass of [0, 1]) {
    for (const { r } of ranked) {
      if (picked.length >= max) break;
      if (picked.some((p) => p.id === r.id)) continue;
      const kind = `${r.target}/${r.taskType}`;
      if (pass === 0 && kinds.has(kind)) continue;
      if (picked.some((p) => similarity(p.input, r.input) > 0.6)) continue;
      const prompt = goldText(r);
      const cost = tokens(r.input) + tokens(prompt) + 20;
      if (used + cost > budget) continue;
      picked.push({ id: r.id, input: r.input, prompt, target: r.target, taskType: r.taskType });
      kinds.add(kind);
      used += cost;
    }
  }
  return picked;
}
