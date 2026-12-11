import assert from "node:assert/strict";
import { test } from "node:test";
import { judgePrompt, runEval, summarizeEval, type EvalCase } from "../src/learn/eval.js";
import { ScriptedProvider } from "./helpers.js";

const c: EvalCase = { id: "c1", input: "summarize this paper", target: "claude", expect: "Paper placeholder" };

test("judgePrompt clamps scores and computes a 0-100 total", async () => {
  const judge = new ScriptedProvider([
    '{"scores":{"intent":5,"completeness":4,"target_fit":9,"faithful":"x","usable":3},"comment":"Too long"}',
  ]);
  const j = await judgePrompt(judge, c, "PROMPT");
  assert.deepEqual(j.scores, { intent: 5, completeness: 4, target_fit: 5, faithful: 1, usable: 3 });
  assert.equal(j.total, 65); // mean 3.6 -> (3.6-1)/4 * 100
  assert.equal(j.comment, "Too long");
  assert.match(judge.calls[0].messages[0].content, /PROMPT/);
  assert.match(judge.calls[0].messages[0].content, /Paper placeholder/);
});

test("runEval records failures and summarizes", async () => {
  const analysis = '{"taskType":"paper-summary","goal":"g","questions":[]}';
  const engine = new ScriptedProvider([analysis, "<prompt>P1</prompt>", "<prompt>P1b</prompt>", "not json"]);
  const judge = new ScriptedProvider(['{"scores":{"intent":5,"completeness":5,"target_fit":5,"faithful":5,"usable":5}}']);
  const results = await runEval(engine, judge, [c, { ...c, id: "c2" }], { concurrency: 1 });
  assert.equal(results[0].prompt, "P1b");
  assert.equal(results[0].judgement?.total, 100);
  assert.match(results[1].error ?? "", /JSON/);
  const s = summarizeEval(results);
  assert.equal(s.cases, 2);
  assert.equal(s.failed, 1);
  assert.equal(s.avgTotal, 100);
  assert.equal(s.byCriterion.intent, 5);
});
