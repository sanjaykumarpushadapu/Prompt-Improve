import assert from "node:assert/strict";
import { test } from "node:test";
import { PromptEngine } from "../src/engine.js";
import { ToolRegistry, calculatorTool, defaultTools, evaluateArithmetic, runReAct, webSearchTool } from "../src/agent/index.js";
import { ScriptedProvider } from "./helpers.js";

const j = (o: unknown) => JSON.stringify(o);
const finish = (findings = "") => j({ thought: "done", action: "finish", findings });

test("calculator evaluates safely", () => {
  assert.equal(evaluateArithmetic("2 + 3 * 4"), 14);
  assert.equal(evaluateArithmetic("(2 + 3) * 4"), 20);
  assert.equal(evaluateArithmetic("-2 ^ 2"), -4);
  assert.equal(evaluateArithmetic("2 ^ 3 ^ 2"), 512);
  assert.equal(evaluateArithmetic("10 % 4 + 0.5"), 2.5);
  assert.throws(() => evaluateArithmetic("1 / 0"));
  assert.throws(() => evaluateArithmetic("process.exit()"));
  assert.throws(() => evaluateArithmetic("2 +"));
});

test("calculator tool returns errors as text", async () => {
  const calc = calculatorTool();
  assert.equal(await calc.run("6*7"), "42");
  assert.match(await calc.run("abc"), /^Error/);
});

test("registry validates names and describes tools", () => {
  const reg = defaultTools();
  assert.deepEqual(reg.list().map((t) => t.name).sort(), ["calculator", "web_search"]);
  assert.match(reg.describe(), /web_search:/);
  assert.throws(() => new ToolRegistry().register({ ...calculatorTool(), name: "Bad Name" }));
});

test("web_search without a search function says it is not configured", async () => {
  assert.match(await webSearchTool().run("react version"), /not configured/);
  assert.equal(await webSearchTool(async (q) => `result for ${q}`).run("x"), "result for x");
  assert.match(await webSearchTool(async () => { throw new Error("boom"); }).run("x"), /search failed \(boom\)/);
});

test("react: finishes immediately when nothing is needed", async () => {
  const p = new ScriptedProvider([finish()]);
  const r = await runReAct(p, { request: "write a poem", tools: defaultTools() });
  assert.equal(r.stoppedBy, "finish");
  assert.equal(r.findings, "");
  assert.equal(r.trace.length, 0);
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0].json, true);
});

test("react: tool call, observation, then finish", async () => {
  const p = new ScriptedProvider([j({ thought: "need the number", action: "calculator", input: "1024*4" }), finish("- 4096 tokens")]);
  const r = await runReAct(p, { request: "budget", tools: defaultTools() });
  assert.equal(r.stoppedBy, "finish");
  assert.equal(r.findings, "- 4096 tokens");
  assert.equal(r.trace[0].observation, "4096");
  const last = p.calls[1].messages.at(-1)!.content;
  assert.match(last, /<observation tool="calculator">\n4096\n<\/observation>/);
});

test("react: unknown tool becomes an error observation", async () => {
  const p = new ScriptedProvider([j({ thought: "", action: "browse", input: "x" }), finish()]);
  const r = await runReAct(p, { request: "x", tools: defaultTools() });
  assert.match(r.trace[0].observation!, /unknown tool "browse"/);
  assert.equal(r.stoppedBy, "finish");
});

test("react: retries once on malformed JSON, stops after two", async () => {
  const ok = await runReAct(new ScriptedProvider(["not json", finish("- a")]), { request: "x", tools: defaultTools() });
  assert.equal(ok.stoppedBy, "finish");
  assert.equal(ok.findings, "- a");
  const bad = await runReAct(new ScriptedProvider(["nope", "still nope"]), { request: "x", tools: defaultTools() });
  assert.equal(bad.stoppedBy, "parse-errors");
});

test("react: repeated identical call stops the loop and keeps observations", async () => {
  const call = j({ thought: "", action: "calculator", input: "2+2" });
  const r = await runReAct(new ScriptedProvider([call, call]), { request: "x", tools: defaultTools() });
  assert.equal(r.stoppedBy, "repeat");
  assert.equal(r.findings, "- calculator(2+2): 4");
});

test("react: stops at maxSteps", async () => {
  const calls = [1, 2, 3].map((n) => j({ thought: "", action: "calculator", input: `${n}+1` }));
  const p = new ScriptedProvider(calls);
  const r = await runReAct(p, { request: "x", tools: defaultTools(), maxSteps: 2 });
  assert.equal(r.stoppedBy, "max-steps");
  assert.equal(r.trace.length, 2);
  assert.equal(p.calls.length, 2);
});

test("react: a throwing custom tool becomes an error observation", async () => {
  const tools = new ToolRegistry([{ name: "flaky", description: "d", inputHint: "i", run: async () => { throw new Error("down"); } }]);
  const r = await runReAct(new ScriptedProvider([j({ action: "flaky", input: "q" }), finish()]), { request: "x", tools });
  assert.match(r.trace[0].observation!, /flaky failed \(down\)/);
});

const analysis = j({ taskType: "coding", goal: "g", inputs: [], constraints: [], missing: [], questions: [], needsReasoning: false, needsResearch: true });
const composed = "<prompt>Do the thing.</prompt><notes>- ok</notes>";

test("engine: research findings reach the compose message", async () => {
  const p = new ScriptedProvider([analysis, j({ action: "calculator", input: "3*3" }), finish("- answer is 9"), composed]);
  const r = await new PromptEngine(p).improve("x", { mode: "quick", research: true });
  assert.equal(r.research?.stoppedBy, "finish");
  const compose = p.calls[3].messages[0].content;
  assert.match(compose, /<research_findings>\n- answer is 9\n<\/research_findings>/);
  assert.match(p.calls[3].messages[0].content, /looked up just now/);
});

test("engine: no research unless asked; auto follows needsResearch", async () => {
  const off = new ScriptedProvider([analysis, composed]);
  const r1 = await new PromptEngine(off).improve("x", { mode: "quick" });
  assert.equal(r1.research, undefined);
  assert.equal(off.calls.length, 2);

  const noNeed = analysis.replace('"needsResearch":true', '"needsResearch":false');
  const auto = new ScriptedProvider([noNeed, composed]);
  const r2 = await new PromptEngine(auto).improve("x", { mode: "quick", research: "auto" });
  assert.equal(r2.research, undefined);

  const steps: string[] = [];
  const auto2 = new ScriptedProvider([analysis, finish(), composed]);
  const r3 = await new PromptEngine(auto2).improve("x", { mode: "quick", research: "auto", onStep: (s) => steps.push(s) });
  assert.equal(r3.research?.stoppedBy, "finish");
  assert.ok(steps.includes("research"));
  assert.doesNotMatch(auto2.calls[2].messages[0].content, /research_findings/);
});
