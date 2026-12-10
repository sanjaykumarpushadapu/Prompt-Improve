import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EventStore, editRatio, summarize, type AppEvent } from "../src/events.js";

const run = (id: string, questions: number, ms: number): AppEvent => ({
  type: "improve", id, at: "2026-12-10T00:00:00Z", input: "x", target: "claude", mode: "guided",
  provider: "scripted", taskType: "general", questions, answers: {}, prompt: "p", before: 10, after: 90, ms,
});

test("editRatio", () => {
  assert.equal(editRatio("abc", "abc"), 0);
  assert.equal(editRatio("hello world", "hello there"), 5 / 11);
  assert.equal(editRatio("", "new"), 1);
});

test("summarize counts latest rating and clean copies", () => {
  const at = "2026-12-10T00:00:01Z";
  const s = summarize([
    run("a", 2, 10000), run("b", 0, 20000), run("c", 1, 30000),
    { type: "rating", id: "a", at, value: -1 },
    { type: "rating", id: "a", at, value: 1 },
    { type: "rating", id: "b", at, value: -1 },
    { type: "copy", id: "a", at, edited: false, editRatio: 0 },
    { type: "copy", id: "b", at, edited: true, editRatio: 0.3 },
    { type: "regenerate", id: "c", at },
  ]);
  assert.deepEqual(s, {
    prompts: 3, rated: 2, thumbsUpRate: 0.5, copied: 2, copyWithoutEditRate: 0.5,
    regenerated: 1, avgQuestions: 1, avgSeconds: 20,
  });
  assert.equal(summarize([]).thumbsUpRate, null);
});

test("EventStore appends and reads JSON lines", async () => {
  const store = new EventStore(join(mkdtempSync(join(tmpdir(), "ev-")), "nested", "events.jsonl"));
  assert.deepEqual(await store.readAll(), []);
  await store.append(run("a", 1, 1000));
  await store.append({ type: "regenerate", id: "a", at: "t" });
  const all = await store.readAll();
  assert.equal(all.length, 2);
  assert.equal(all[1].type, "regenerate");
});
