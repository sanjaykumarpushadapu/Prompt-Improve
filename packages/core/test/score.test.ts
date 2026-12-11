import assert from "node:assert/strict";
import { test } from "node:test";
import { scorePrompt } from "../src/score.js";
import { parseJsonObject } from "../src/utils/json.js";

test("plain request scores low, structured prompt scores high", () => {
  const plain = scorePrompt("fix my code");
  const good = scorePrompt(`You are a senior TypeScript engineer.
## Context
I am building a CLI that parses CSV files; my goal is to stream large files.
## Task
Refactor the parser to stream rows instead of loading the whole file.
## Constraints
Do not change the public API. Only use Node built-ins.
## Output format
Return the full updated file as a code block, then 3 bullets explaining the change.
Make sure existing tests pass. If anything is unclear, state your assumptions.`);
  assert.ok(plain.score < 40, `plain=${plain.score}`);
  assert.equal(good.score, 100);
  assert.ok(plain.checks.find((c) => c.id === "format" && !c.passed)?.tip);
});

test("parseJsonObject reads fenced and bare JSON", () => {
  assert.deepEqual(parseJsonObject('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonObject('Sure! {"a":{"b":2}} done'), { a: { b: 2 } });
  assert.throws(() => parseJsonObject("no json"), /did not return JSON/);
});
