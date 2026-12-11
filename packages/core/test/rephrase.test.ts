import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHistory } from "../src/learn/history.js";
import { summarize, type AppEvent } from "../src/events.js";
import { normalizeRephraseResult, rephraseText } from "../src/rephrase/rephrase.js";
import { clarityRating, fleschReadingEase, scoreRephrase } from "../src/rephrase/score.js";
import { ScriptedProvider } from "./helpers.js";

const input = "The `useEfect` hook dont run when teh props change.";

test("rephraseText returns the JSON contract and keeps the caller's original text", async () => {
  const provider = new ScriptedProvider([
    "```json\n" + JSON.stringify({
      original_text: "model must not be able to change this",
      corrected_text: "The `useEfect` hook doesn't run when the props change.",
      changes: [
        { original: "teh", corrected: "the", type: "spelling", reason: "Typo" },
        { original: "dont", corrected: "doesn't", type: "grammar", reason: "Subject-verb agreement" },
      ],
      metadata: { spelling_errors: ["teh -> the"], grammar_issues: ["dont -> doesn't: subject-verb agreement"] },
    }) + "\n```",
  ]);
  const result = await rephraseText(provider, input);
  assert.equal(result.original_text, input);
  assert.equal(result.corrected_text, "The `useEfect` hook doesn't run when the props change.");
  assert.deepEqual(result.changes.map((c) => c.type), ["spelling", "grammar"]);
  assert.deepEqual(result.metadata.spelling_errors, ["teh -> the"]);
  assert.equal(provider.calls[0].json, true);
  assert.match(provider.calls[0].messages[0].content, /<text>\n[\s\S]*useEfect[\s\S]*\n<\/text>/);
});

test("rephrase mode fixes spelling and grammar before rephrasing the corrected text", async () => {
  const reply = JSON.stringify({ corrected_text: input, changes: [] });
  const strict = new ScriptedProvider([reply]);
  const loose = new ScriptedProvider([reply]);
  await rephraseText(strict, input);
  await rephraseText(loose, input, { rephrase: true });
  assert.match(strict.calls[0].system, /Do not rephrase/);
  assert.match(strict.calls[0].system, /"type": "spelling" \| "grammar",/);
  assert.match(loose.calls[0].system, /First, correct all spelling, grammar and punctuation errors/);
  assert.match(loose.calls[0].system, /Then, rephrase the corrected text/);
  assert.match(loose.calls[0].system, /rephrase the corrected text for clarity/);
  assert.doesNotMatch(loose.calls[0].system, /only when it is unclear or awkward/);
  assert.match(loose.calls[0].system, /"type": "spelling" \| "grammar" \| "rephrase"/);
});

test("normalizeRephraseResult drops no-op changes, relabels rephrases in strict mode and fills missing metadata", () => {
  const r = normalizeRephraseResult(
    {
      corrected_text: "It doesn't work.",
      changes: [
        { original: "dont", corrected: "doesn't", type: "rephrase" },
        { original: "same", corrected: "same", type: "spelling" },
        { original: "wrk", corrected: "work", type: "spelling" },
        { corrected: "missing original" },
      ],
    },
    "It dont wrk.",
    false,
  );
  assert.deepEqual(r.changes.map((c) => [c.original, c.type]), [["dont", "grammar"], ["wrk", "spelling"]]);
  assert.deepEqual(r.metadata, { spelling_errors: ["wrk -> work"], grammar_issues: ["dont -> doesn't"] });
});

test("normalizeRephraseResult reports no changes when the text came back unchanged or empty", () => {
  const unchanged = normalizeRephraseResult({ corrected_text: "Fine.", changes: [{ original: "a", corrected: "b", type: "grammar" }] }, "Fine.", true);
  assert.deepEqual(unchanged.changes, []);
  assert.deepEqual(unchanged.metadata, { spelling_errors: [], grammar_issues: [] });
  assert.equal(normalizeRephraseResult({ corrected_text: "  " }, "Keep me.", true).corrected_text, "Keep me.");
});

test("rephraseText rejects empty and oversized input without calling the model", async () => {
  const provider = new ScriptedProvider([]);
  await assert.rejects(rephraseText(provider, "   "), /empty/);
  await assert.rejects(rephraseText(provider, "x".repeat(20_001)), /too long/);
  assert.equal(provider.calls.length, 0);
});

test("rephrase events do not count as prompts in stats or learning history", () => {
  const events: AppEvent[] = [{
    type: "proofread", id: "p1", at: "2026-01-01T00:00:00.000Z", input: "a", corrected: "b", rephrase: false,
    provider: "scripted", changes: 1, spellingErrors: 1, grammarIssues: 0, ms: 10,
  }];
  assert.equal(summarize(events).prompts, 0);
  assert.deepEqual(buildHistory(events), []);
});

test("scoreRephrase gives full fidelity and similarity when the text is unchanged", () => {
  const text = "Run `npm test` before you push the branch.";
  const q = scoreRephrase(text, text);
  assert.equal(q.semanticSimilarity, 100);
  assert.equal(q.technicalFidelity, 100);
  assert.deepEqual(q.missingTerms, []);
  assert.equal(q.clarity.before, q.clarity.after);
});

test("scoreRephrase reports technical terms the rephrase altered", () => {
  const original = "Set `MAX_RETRIES` to 3 in config/app.json and call the REST API with getUser().";
  const rephrased = "Set `maxRetries` to three in the config file and call the REST API with getUser().";
  const q = scoreRephrase(original, rephrased);
  assert.ok(q.missingTerms.includes("MAX_RETRIES"));
  assert.ok(q.missingTerms.includes("3"));
  assert.ok(q.missingTerms.includes("config/app.json"));
  assert.ok(!q.missingTerms.includes("REST"));
  assert.ok(!q.missingTerms.includes("getUser()"));
  assert.ok(q.technicalFidelity < 100);
  assert.ok(q.semanticSimilarity < 100);
});

test("scoreRephrase weights similarity, fidelity and clarity 40/40/20", () => {
  const q = scoreRephrase("The cat sat.", "A dog ran.");
  assert.equal(q.semanticSimilarity, 0);
  assert.equal(q.termsChecked, 0);
  assert.equal(q.technicalFidelity, 100);
  assert.equal(q.score, Math.round(40 + (q.clarity.after / 5) * 20));
});

test("fleschReadingEase rates short plain sentences easier than long technical ones", () => {
  const easy = fleschReadingEase("The test runs fast. It is easy to read.");
  const hard = fleschReadingEase("Asynchronous initialization of configuration repositories necessitates comprehensive synchronization considerations.");
  assert.ok(easy > hard);
  assert.equal(clarityRating(easy), 5);
  assert.equal(clarityRating(-20), 1);
});
