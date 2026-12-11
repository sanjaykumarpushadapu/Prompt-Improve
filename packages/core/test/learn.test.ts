import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PromptEngine } from "../src/engine.js";
import type { AppEvent, ImproveEvent } from "../src/events.js";
import {
  InstructionStore, buildHistory, computeMetrics, exampleQuality, isHeldOut, parseRubric, pickProblemCases,
  runRefinement, scoreWithRubric, selectExamples, type HistoryRecord,
} from "../src/learn/index.js";
import type { CompletionRequest, Provider } from "../src/types.js";
import { ScriptedProvider } from "./helpers.js";

const j = (o: unknown) => JSON.stringify(o);
/** Ids on each side of the held-out split, found by scanning, so tests do not depend on hash values. */
function ids(heldOut: boolean, n: number, prefix = "id"): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < n; i++) if (isHeldOut(`${prefix}-${i}`) === heldOut) out.push(`${prefix}-${i}`);
  return out;
}
const improve = (id: string, over: Partial<ImproveEvent> = {}): ImproveEvent => ({
  type: "improve", id, at: "2026-12-09T10:00:00.000Z", input: `request ${id}`, target: "claude", mode: "guided", provider: "fake",
  taskType: "coding", questions: 0, answers: {}, prompt: `prompt for ${id}`, before: 20, after: 80, ms: 1000, ...over,
});

test("history joins events per run; latest rating wins; old runs default to v1", () => {
  const events: AppEvent[] = [
    improve("a"),
    { type: "rating", id: "a", at: "t", value: -1, note: "too long" },
    { type: "rating", id: "a", at: "t", value: 1 },
    { type: "copy", id: "a", at: "t", edited: true, editRatio: 0.3, copied: "my edit" },
    { type: "score", id: "a", at: "t", scores: {}, mean: 4.2, total: 80, comment: "ok", judge: "fake" },
    improve("b", { instructionVersion: "v3" }),
    { type: "copy", id: "b", at: "t", edited: false, editRatio: 0 },
    { type: "rating", id: "zzz", at: "t", value: 1 },
  ];
  const [a, b] = buildHistory(events);
  assert.equal(a.rating, 1);
  assert.equal(a.editedText, "my edit");
  assert.equal(a.rubric?.mean, 4.2);
  assert.equal(a.instructionVersion, "v1");
  assert.equal(b.accepted, true);
  assert.equal(b.instructionVersion, "v3");
  assert.equal(buildHistory(events).length, 2);
});

test("held-out split is stable and about 20%", () => {
  const all = Array.from({ length: 2000 }, (_, i) => `run-${i}`);
  const share = all.filter((id) => isHeldOut(id)).length / all.length;
  assert.ok(share > 0.15 && share < 0.25, `share ${share}`);
  assert.equal(isHeldOut("run-7"), isHeldOut("run-7"));
});

test("rubric: parses, clamps, and counts missing dimensions as 1", async () => {
  const r = parseRubric(j({ scores: { clarity: 9, context: 4, constraints: 3, output_format: "x" }, comment: "c" }));
  assert.deepEqual(r.scores, { clarity: 5, context: 4, constraints: 3, output_format: 1, faithful: 1 });
  assert.equal(r.mean, 2.8);
  assert.equal(r.total, 45);
  const judge = new ScriptedProvider([j({ scores: { clarity: 5, context: 5, constraints: 5, output_format: 5, faithful: 5 }, comment: "" })]);
  const s = await scoreWithRubric(judge, { input: "x", target: "claude", prompt: "p" });
  assert.equal(s.total, 100);
  assert.equal(judge.calls[0].json, true);
  assert.match(judge.calls[0].system, /output_format/);
  assert.match(judge.calls[0].messages[0].content, /<improved_prompt>\np\n<\/improved_prompt>/);
});

test("few-shot: never thumbs-down or held-out; edits rank first; respects budget, variety and self-exclusion", () => {
  const train = ids(false, 6);
  const [held] = ids(true, 1);
  const topics = ["fix the login bug", "write a blog post about tea", "summarize quarterly sales numbers", "plan a trip to Goa", "refactor payment module", "explain kubernetes pods", "draft an email"];
  let k = 0;
  const rec = (id: string, over: Partial<HistoryRecord>): HistoryRecord => ({
    id, at: "2026-12-09", day: "2026-12-09", input: topics[k++], improved: `prompt ${id}`, target: "claude",
    taskType: "coding", instructionVersion: "v1", accepted: false, regenerated: false, ...over,
  });
  const history = [
    rec(train[0], { rating: 1 }),
    rec(train[1], { rating: -1, accepted: true }),
    rec(train[2], { editedText: "the person's better prompt", editRatio: 0.4, taskType: "writing" }),
    rec(train[3], { rubric: { mean: 4.6, total: 90, comment: "" }, target: "chatgpt" }),
    rec(train[4], { rubric: { mean: 2.0, total: 25, comment: "" } }),
    rec(train[5], { rating: 1, input: "the current request" }),
    rec(held, { rating: 1 }),
  ];
  assert.equal(exampleQuality(history[1]), null);
  assert.equal(exampleQuality(history[4]), null);
  const picked = selectExamples(history, { target: "claude", taskType: "coding", input: "the current request" });
  const pickedIds = picked.map((p) => p.id);
  assert.ok(!pickedIds.includes(train[1]) && !pickedIds.includes(train[4]) && !pickedIds.includes(train[5]) && !pickedIds.includes(held));
  assert.equal(picked.length, 3);
  assert.equal(picked.find((p) => p.id === train[2])?.prompt, "the person's better prompt");
  assert.deepEqual(selectExamples(history, { target: "claude", budgetTokens: 10 }), []);
});

test("compose sees learned guidance and few-shot examples", async () => {
  const analysis = j({ taskType: "coding", goal: "g", inputs: [], constraints: [], missing: [], questions: [], needsReasoning: false });
  const p = new ScriptedProvider([analysis, "<prompt>P</prompt><notes></notes>"]);
  let seenType = "";
  const r = await new PromptEngine(p).improve("x", {
    mode: "quick",
    guidance: "- Always end with a checklist.",
    examples: (a) => { seenType = a.taskType; return [{ id: "e1", input: "old request", prompt: "old good prompt", target: "claude", taskType: "coding" }]; },
  });
  assert.equal(seenType, "coding");
  assert.match(p.calls[1].system, /Extra rules learned from this person's feedback[^\n]*\n- Always end with a checklist\./);
  assert.match(p.calls[1].messages[0].content, /^<examples>[\s\S]*<request>\nold request\n<\/request>\n<good_prompt>\nold good prompt\n<\/good_prompt>/);
  assert.equal(r.examples?.[0].id, "e1");
});

test("instruction store: baseline, candidates, no promotion without held-out, rollback", async () => {
  const store = new InstructionStore(join(await mkdtemp(join(tmpdir(), "pi-")), "instructions.json"));
  assert.equal((await store.active()).id, "v1");
  const c = await store.addCandidate("- rule", "test");
  assert.equal(c.id, "v2");
  assert.equal(c.parent, "v1");
  await assert.rejects(store.decide("v2", "active", undefined, "x"), /without a held-out/);
  const held = { at: "t", n: 10, mean: 4, baselineMean: 3, baselineVersion: "v1", wins: 6, losses: 1, ties: 3 };
  await store.decide("v2", "active", held, "promoted");
  assert.equal((await store.active()).id, "v2");
  assert.equal((await store.load()).versions[0].status, "retired");
  await store.rollback();
  assert.equal((await store.active()).id, "v1");
  await assert.rejects(store.rollback(), /no parent/);
  await store.rollback("v2");
  assert.equal((await store.active()).id, "v2");
});

/**
 * Deterministic fake model. The proposed rules carry a marker; prompts written under a rule with GOOD in it
 * get high grades, under BAD low grades, otherwise middling. Works with any call order (concurrency).
 */
class FakeLLM implements Provider {
  readonly name = "fake";
  calls = 0;
  constructor(public proposal: string) {}
  async complete(req: CompletionRequest): Promise<string> {
    this.calls++;
    const user = req.messages.at(-1)!.content;
    if (req.system.includes("You maintain the extra rules")) return `<guidance>\n${this.proposal}\n</guidance><rationale>fix it</rationale>`;
    if (req.system.includes("strict, consistent grader")) {
      const s = user.includes("GOOD") ? 5 : user.includes("BAD") ? 2 : 3;
      return j({ scores: { clarity: s, context: s, constraints: s, output_format: s, faithful: s }, comment: "" });
    }
    if (req.json) return j({ taskType: "coding", goal: "g", inputs: [], constraints: [], missing: [], questions: [], needsReasoning: false });
    const marker = req.system.includes("GOOD") ? "GOOD" : req.system.includes("BAD") ? "BAD" : "PLAIN";
    return `<prompt>${marker} prompt</prompt><notes></notes>`;
  }
}

async function seeded(heldOutCount: number) {
  const now = new Date().toISOString();
  const events: AppEvent[] = [];
  for (const id of ids(false, 4, "train")) {
    events.push(improve(id, { at: now }), { type: "rating", id, at: now, value: -1, note: "missing output format" });
  }
  for (const id of ids(true, heldOutCount, "held")) events.push(improve(id, { at: now, input: `held-out request ${id}` }));
  const store = new InstructionStore(join(await mkdtemp(join(tmpdir(), "pi-")), "instructions.json"));
  return { events, store };
}

test("refinement: nothing to learn from", async () => {
  const { store } = await seeded(0);
  const r = await runRefinement({ events: [improve("x")], store, engineProvider: new FakeLLM("- GOOD") });
  assert.equal(r.status, "no-cases");
});

test("refinement: too few held-out prompts is reported, not promoted", async () => {
  const { events, store } = await seeded(3);
  const r = await runRefinement({ events, store, engineProvider: new FakeLLM("- GOOD rule") });
  assert.equal(r.status, "insufficient-data");
  assert.match(r.message, /Only 3 held-out/);
  assert.equal((await store.active()).id, "v1");
  assert.equal((await store.load()).versions[1].status, "insufficient-data");
});

test("refinement: a worse candidate is rejected, a better one is promoted, rollback restores", async () => {
  const { events, store } = await seeded(8);
  const bad = await runRefinement({ events, store, engineProvider: new FakeLLM("- BAD rule"), concurrency: 3 });
  assert.equal(bad.status, "rejected");
  assert.equal(bad.comparison?.n, 8);
  assert.equal(bad.comparison?.mean, 2);
  assert.equal(bad.comparison?.baselineMean, 3);
  assert.equal((await store.active()).id, "v1");

  const good = await runRefinement({ events, store, engineProvider: new FakeLLM("- GOOD rule") });
  assert.equal(good.status, "promoted");
  assert.equal(good.candidate?.id, "v3");
  assert.equal((await store.active()).guidance, "- GOOD rule");
  const v3 = (await store.load()).versions.find((v) => v.id === "v3")!;
  assert.equal(v3.heldOut?.mean, 5);
  assert.equal(v3.heldOut?.wins, 8);

  await store.rollback();
  assert.equal((await store.active()).id, "v1");
});

test("refinement: weak cases come only from the training side", () => {
  const [held] = ids(true, 1);
  const [train] = ids(false, 1);
  const now = new Date().toISOString();
  const history = buildHistory([
    improve(held, { at: now }), { type: "rating", id: held, at: now, value: -1 },
    improve(train, { at: now }), { type: "rating", id: train, at: now, value: -1 },
  ]);
  assert.deepEqual(pickProblemCases(history).map((c) => c.id), [train]);
});

test("metrics: per day and per version", () => {
  const events: AppEvent[] = [
    improve("a", { at: "2026-12-08T09:00:00Z" }),
    { type: "score", id: "a", at: "t", scores: {}, mean: 3, total: 50, comment: "", judge: "f" },
    { type: "rating", id: "a", at: "t", value: -1 },
    improve("b", { at: "2026-12-09T09:00:00Z", instructionVersion: "v2" }),
    { type: "score", id: "b", at: "t", scores: {}, mean: 5, total: 100, comment: "", judge: "f" },
    { type: "rating", id: "b", at: "t", value: 1 },
    improve("c", { at: "2026-12-09T10:00:00Z", instructionVersion: "v2" }),
    { type: "rating", id: "c", at: "t", value: 1 },
  ];
  const m = computeMetrics(events, {
    active: "v2",
    versions: [
      { id: "v1", createdAt: "t", parent: null, guidance: "", status: "retired", notes: [] },
      { id: "v2", createdAt: "t", parent: "v1", guidance: "- r", status: "active", notes: [], heldOut: { at: "t", n: 9, mean: 4.1, baselineMean: 3.6, baselineVersion: "v1", wins: 5, losses: 1, ties: 3 } },
    ],
  });
  assert.deepEqual(m.byDay.map((d) => [d.day, d.prompts, d.avgRubric, d.thumbsUpRate]), [["2026-12-08", 1, 3, 0], ["2026-12-09", 2, 5, 1]]);
  const v2 = m.byVersion.find((v) => v.version === "v2")!;
  assert.equal(v2.prompts, 2);
  assert.equal(v2.heldOutMean, 4.1);
  assert.equal(m.byVersion.find((v) => v.version === "v1")!.avgRubric, 3);
});
