// Score the engine on evals/cases.json with an LLM judge.
// Usage: npm run eval -- [--limit 5] [--only id1,id2] [--concurrency 2] [--judge anthropic|claude-code|github-copilot|openai|ollama]
//                        [--label name] [--self-check]
// Calls real models: every case runs the engine pipeline plus one judge call. Not a test.
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createProvider, loadEnv, runEval, summarizeEval } from "@prompt-improver/core";

// Repo root, so paths and .env lookup work from any cwd.
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
loadEnv(root);
const { values } = parseArgs({
  options: {
    limit: { type: "string" },
    only: { type: "string" },
    concurrency: { type: "string", default: "2" },
    judge: { type: "string" },
    label: { type: "string" },
    "self-check": { type: "boolean", default: false },
  },
});

let cases = JSON.parse(await readFile(join(root, "evals/cases.json"), "utf8"));
// --only filters by id first, then --limit takes the first N of what is left.
if (values.only) {
  const ids = new Set(values.only.split(","));
  cases = cases.filter((c) => ids.has(c.id));
}
if (values.limit) cases = cases.slice(0, Number(values.limit));

const engine = createProvider();
// Without --judge the engine grades its own output; a different judge gives a less biased score.
const judge = values.judge ? createProvider({ provider: values.judge }) : engine;
console.log(`Evaluating ${cases.length} cases · engine: ${engine.name} · judge: ${judge.name}${values["self-check"] ? " · self-check on" : ""}\n`);

const results = await runEval(engine, judge, cases, {
  concurrency: Number(values.concurrency),
  selfCheck: values["self-check"],
  // Print each case as it finishes (completion order, not file order).
  onResult: (r, done) => {
    const score = r.judgement ? String(r.judgement.total).padStart(3) : "ERR";
    console.log(`[${String(done).padStart(2)}/${cases.length}] ${score}  ${r.id.padEnd(22)} ${r.judgement?.comment ?? r.error ?? ""}`);
  },
});
const summary = summarizeEval(results);

const dir = join(root, "evals/results");
await mkdir(dir, { recursive: true });
// Find the previous run before writing this one. ISO-timestamp names sort chronologically.
const previous = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort().at(-1);
// Colons and dots are not allowed in Windows file names.
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const file = join(dir, `${stamp}${values.label ? "-" + values.label : ""}.json`);
await writeFile(file, JSON.stringify({ at: new Date().toISOString(), engine: engine.name, judge: judge.name, label: values.label ?? null, summary, results }, null, 2));

console.log(`\nAverage judge score: ${summary.avgTotal ?? "n/a"}/100   failed: ${summary.failed}/${summary.cases}`);
console.log("By criterion (1-5):", summary.byCriterion);
if (summary.avgSelfCheckSteps !== null) console.log(`Self-check steps per case: ${summary.avgSelfCheckSteps}`);
if (previous) {
  const prev = JSON.parse(await readFile(join(dir, previous), "utf8"));
  // Only a rough check: a different case count means the averages are not comparable.
  const same = prev.results.length === results.length;
  const delta = summary.avgTotal !== null && prev.summary.avgTotal !== null ? Math.round((summary.avgTotal - prev.summary.avgTotal) * 100) / 100 : null;
  console.log(`Previous run (${previous}): ${prev.summary.avgTotal}/100 → change ${delta === null ? "n/a" : (delta >= 0 ? "+" : "") + delta}${same ? "" : " (different case set, not comparable)"}`);
}
console.log(`Saved ${file}`);
