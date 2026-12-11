// Self-improvement loop: refinement job, metrics, instruction versions.
// Usage:
//   npm run refine   -- [--days 14] [--min-heldout 8] [--max-heldout 12] [--margin 0.1] [--judge <provider>] [--with-eval-cases] [--concurrency 2]
//   npm run metrics
//   npm run versions                 list instruction versions
//   npm run versions -- rollback [id] make the parent (or the given version) active again
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { EventStore, InstructionStore, computeMetrics, createProvider, loadEnv, runRefinement } from "@prompt-improver/core";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
loadEnv(root);
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    days: { type: "string", default: "14" },
    "min-heldout": { type: "string", default: "8" },
    "max-heldout": { type: "string", default: "12" },
    margin: { type: "string", default: "0.1" },
    judge: { type: "string" },
    "with-eval-cases": { type: "boolean", default: false },
    concurrency: { type: "string", default: "2" },
  },
});
const [command = "metrics", arg] = positionals;

// Same locations as the server: EVENTS_FILE or data/events.jsonl; instructions.json next to it.
const events = new EventStore(process.env.EVENTS_FILE || join(root, "data", "events.jsonl"));
const store = new InstructionStore(process.env.INSTRUCTIONS_FILE || join(dirname(events.file), "instructions.json"));

const table = (rows, cols) => {
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? "-").length)));
  console.log(cols.map((c, i) => c.padEnd(w[i])).join("  "));
  for (const r of rows) console.log(cols.map((c, i) => String(r[c] ?? "-").padEnd(w[i])).join("  "));
};

if (command === "metrics") {
  const m = computeMetrics(await events.readAll(), await store.load());
  console.log(`Active instruction version: ${m.active}\n\nPer day (rubric is 1-5):`);
  table(m.byDay, ["day", "prompts", "scored", "avgRubric", "rated", "thumbsUpRate", "acceptRate"]);
  console.log("\nPer instruction version (heldOut = score on held-out prompts when it was tested):");
  table(m.byVersion, ["version", "status", "prompts", "avgRubric", "thumbsUpRate", "heldOutMean", "heldOutBaseline", "heldOutN"]);
} else if (command === "versions" && arg === "rollback") {
  const data = await store.rollback(positionals[2]);
  console.log(`Active instruction version is now ${data.active}.`);
} else if (command === "versions") {
  const data = await store.load();
  for (const v of data.versions) {
    console.log(`${v.id === data.active ? "*" : " "} ${v.id}  ${v.status.padEnd(17)} parent=${v.parent ?? "-"}  ${v.createdAt.slice(0, 16)}`);
    for (const n of v.notes) console.log(`      ${n}`);
    if (v.guidance) console.log(v.guidance.split("\n").map((l) => `      ${l}`).join("\n"));
  }
} else if (command === "refine") {
  const engineProvider = createProvider();
  const judge = values.judge ? createProvider({ provider: values.judge }) : engineProvider;
  let extraHeldOut = [];
  if (values["with-eval-cases"]) {
    const cases = JSON.parse(await readFile(join(root, "evals/cases.json"), "utf8"));
    extraHeldOut = cases.map((c) => ({ id: `case:${c.id}`, input: c.input, target: c.target }));
  }
  const report = await runRefinement({
    events: await events.readAll(),
    store,
    engineProvider,
    judge,
    days: Number(values.days),
    minHeldOut: Number(values["min-heldout"]),
    maxHeldOut: Number(values["max-heldout"]),
    margin: Number(values.margin),
    extraHeldOut,
    concurrency: Number(values.concurrency),
    log: (m) => console.log(m),
  });
  console.log(`\n${report.status.toUpperCase()}: ${report.message}\nActive instruction version: ${report.active}`);
} else {
  console.error(`Unknown command "${command}". Use refine, metrics, versions or versions rollback [id].`);
  process.exit(1);
}
