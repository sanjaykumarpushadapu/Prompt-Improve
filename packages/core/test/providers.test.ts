import assert from "node:assert/strict";
import { test } from "node:test";
import { AnthropicProvider, OllamaProvider, OpenAIProvider, createProvider } from "../src/providers/index.js";

function fakeFetch(reply: unknown, seen: { url?: string; body?: any; headers?: any }) {
  return (async (url: string, init: any) => {
    seen.url = url;
    seen.body = JSON.parse(init.body);
    seen.headers = init.headers;
    return new Response(JSON.stringify(reply), { status: 200 });
  }) as unknown as typeof fetch;
}

test("anthropic request shape", async () => {
  const seen: any = {};
  const p = new AnthropicProvider({ apiKey: "k", fetchImpl: fakeFetch({ content: [{ type: "text", text: "hi" }] }, seen) });
  const out = await p.complete({ system: "S", messages: [{ role: "user", content: "U" }], json: true });
  assert.equal(out, "hi");
  assert.equal(seen.url, "https://api.anthropic.com/v1/messages");
  assert.equal(seen.headers["x-api-key"], "k");
  assert.match(seen.body.system, /JSON object/);
  assert.equal(seen.body.messages[0].content, "U");
});

test("openai request shape", async () => {
  const seen: any = {};
  const p = new OpenAIProvider({ apiKey: "k", model: "m", fetchImpl: fakeFetch({ choices: [{ message: { content: "ok" } }] }, seen) });
  assert.equal(await p.complete({ system: "S", messages: [{ role: "user", content: "U" }], json: true }), "ok");
  assert.equal(seen.body.messages[0].role, "system");
  assert.deepEqual(seen.body.response_format, { type: "json_object" });
  assert.equal(seen.headers.authorization, "Bearer k");
});

test("ollama request shape", async () => {
  const seen: any = {};
  const p = new OllamaProvider({ fetchImpl: fakeFetch({ message: { content: "local" } }, seen) });
  assert.equal(await p.complete({ system: "S", messages: [{ role: "user", content: "U" }], json: true }), "local");
  assert.equal(seen.url, "http://localhost:11434/api/chat");
  assert.equal(seen.body.format, "json");
  assert.equal(seen.body.stream, false);
});

test("createProvider picks from env", () => {
  assert.equal(createProvider({}, { ANTHROPIC_API_KEY: "a" }).name, "anthropic");
  assert.equal(createProvider({}, { OPENAI_API_KEY: "o" }).name, "openai");
  assert.equal(createProvider({}, {}).name, "ollama");
  assert.throws(() => createProvider({ provider: "anthropic" }, {}), /ANTHROPIC_API_KEY/);
});

test("empty .env values count as unset", () => {
  const p = createProvider({}, { PROMPT_PROVIDER: "", PROMPT_MODEL: "", OPENAI_API_KEY: "o", OPENAI_BASE_URL: "" }) as any;
  assert.equal(p.name, "openai");
  assert.equal(p.opts.model, undefined);
  assert.equal(p.opts.baseUrl, undefined);
});

test("claude-code provider runs `claude -p` with JSON output and no API key", async () => {
  const { mkdtempSync, writeFileSync, chmodSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { ClaudeCodeProvider } = await import("../src/providers/claude-code.js");
  const dir = mkdtempSync(join(tmpdir(), "fake-claude-"));
  const bin = join(dir, "claude");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
let input = ""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  const a = process.argv.slice(2);
  const sys = a[a.indexOf("--system-prompt") + 1];
  console.log(JSON.stringify({ type: "result", is_error: false, result: JSON.stringify({ input, sys, hasKey: Boolean(process.env.ANTHROPIC_API_KEY), tools: a[a.indexOf("--tools") + 1], model: a.includes("--model") ? a[a.indexOf("--model") + 1] : null }) }));
});`,
  );
  chmodSync(bin, 0o755);
  process.env.ANTHROPIC_API_KEY = "should-not-leak";
  try {
    const p = new ClaudeCodeProvider({ command: bin, model: "sonnet" });
    const out = JSON.parse(await p.complete({ system: "SYS", messages: [{ role: "user", content: "hello" }], json: true }));
    assert.equal(out.input, "hello");
    assert.match(out.sys, /^SYS[\s\S]*JSON object/);
    assert.equal(out.hasKey, false);
    assert.equal(out.tools, "");
    assert.equal(out.model, "sonnet");
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
  await assert.rejects(new ClaudeCodeProvider({ command: join(dir, "missing") }).complete({ system: "", messages: [] }), /not installed/);
  assert.equal(createProvider({ provider: "claude-code" }, {}).name, "claude-code");
});
