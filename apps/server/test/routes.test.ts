import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("attachment HTTP routes preserve two-phase, agent and text-only behavior without retaining payloads", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "prompt-attachment-routes-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls: { messages: { content: unknown }[]; response_format?: unknown }[] = [];
  const analysis = { taskType: "coding", goal: "Use the specification", questions: [
    { id: "q1", question: "Which output?", defaultAnswer: "A plan" },
  ] };
  const model = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    calls.push(body);
    res.setHeader("content-type", "application/json");
    const content = body.response_format ? JSON.stringify(analysis) : "<prompt>Implement single sign-on.</prompt>";
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  t.after(() => new Promise<void>((resolve, reject) => model.close((error) => error ? reject(error) : resolve())));
  const address = model.address();
  assert.ok(address && typeof address === "object");
  // Disable dotenv loading explicitly; tests must never load the developer's credentials or data.
  const bootstrap = `
    process.loadEnvFile = () => {};
    const { Server } = await import("node:http");
    const listen = Server.prototype.listen;
    Server.prototype.listen = function (...args) {
      this.once("listening", () => process.send({ port: this.address().port }));
      return listen.apply(this, args);
    };
    await import(${JSON.stringify(new URL("../src/index.ts", import.meta.url).href)});
  `;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", bootstrap], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      HOST: "127.0.0.1", PORT: "0", PROMPT_PROVIDER: "openai", OPENAI_API_KEY: "test-only",
      OPENAI_BASE_URL: `http://127.0.0.1:${address.port}`,
      EVENTS_FILE: join(directory, "events.jsonl"), INSTRUCTIONS_FILE: join(directory, "instructions.json"),
      RUBRIC_SCORING: "off",
    },
  });
  const exit = once(child, "exit");
  t.after(async () => { child.kill(); await exit; });
  let diagnostics = "";
  child.stderr?.on("data", (chunk) => { diagnostics += chunk; });
  const ready = once(child, "message", { signal: AbortSignal.timeout(15_000) });
  const [message] = await Promise.race([
    ready,
    exit.then(() => { throw new Error(`Test server exited before ready: ${diagnostics}`); }),
  ]);
  assert.equal(typeof message.port, "number");
  const base = `http://127.0.0.1:${message.port}`;
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const config = await fetch(`${base}/api/config`).then((response) => response.json());
  assert.equal(config.attachments.supportsImages, true);
  assert.equal(config.attachments.maxTotalBytes, 15 * 1024 * 1024);
  const attachments = [
    { name: "spec.txt", mediaType: "text/plain", data: Buffer.from("Unique attachment evidence").toString("base64") },
    { name: "screen.png", mediaType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" },
  ];
  const analyzed = await post("/api/analyze", { input: "Improve this", attachments });
  assert.equal(analyzed.status, 200);
  assert.equal(analyzed.body.analysis.questions.length, 1);
  const improved = await post("/api/improve", {
    input: "Improve this", attachments, analysis: analyzed.body.analysis, answers: { q1: "A plan" },
  });
  assert.equal(improved.status, 200);
  assert.equal(improved.body.input, "Improve this");
  assert.equal(improved.body.prompt, "Implement single sign-on.");
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.match(JSON.stringify(call.messages), /Unique attachment evidence/);
    assert.match(JSON.stringify(call.messages), /data:image\/png;base64,/);
  }
  const count = calls.length;
  const invalid = await post("/api/agent/improve", { input: "Improve", attachments: [{}] });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.status, "failed");
  assert.equal(calls.length, count);
  const needsInput = await post("/api/agent/improve", { input: "Improve", attachments, clarify: "ask" });
  assert.equal(needsInput.body.status, "needs_input");
  const agent = await post("/api/agent/improve", {
    input: "Improve", attachments, clarify: "ask", analysis: needsInput.body.analysis, answers: { q1: "A plan" },
  });
  assert.equal(agent.body.status, "completed");
  const textOnly = await post("/api/improve", { input: "Text only", mode: "quick" });
  assert.equal(textOnly.status, 200);
  assert.equal(typeof calls.at(-1)?.messages[1].content, "string");
  const proofread = await post("/api/proofread", { text: "Text", attachments });
  assert.equal(proofread.status, 400);
  const plainProofread = await post("/api/proofread", { text: "Text", rephrase: true });
  assert.equal(plainProofread.status, 200);
  assert.equal(plainProofread.body.original_text, "Text");
  const missingFeedback = await post("/api/revise", { input: "Improve this", prompt: "Implement single sign-on." });
  assert.equal(missingFeedback.status, 400);
  const revised = await post("/api/revise", {
    id: improved.body.id, input: "Improve this", prompt: "Implement single sign-on.", feedback: "Make it shorter",
    analysis: analyzed.body.analysis, answers: { q1: "A plan" }, attachments,
  });
  assert.equal(revised.status, 200);
  assert.equal(revised.body.prompt, "Implement single sign-on.");
  assert.notEqual(revised.body.id, improved.body.id);
  assert.match(JSON.stringify(calls.at(-1)?.messages[1].content), /Make it shorter/);
  // A feedback write flushes after preceding improve writes, without timing-based sleeps.
  await post("/api/feedback", { id: improved.body.id, type: "rating", value: 1 });
  const events = await readFile(join(directory, "events.jsonl"), "utf8");
  assert.doesNotMatch(events, /Unique attachment evidence|iVBORw0KGgo|spec\.txt|attachments/);
});
