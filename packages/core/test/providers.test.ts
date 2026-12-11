import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { test } from "node:test";
import { AnthropicProvider, GitHubCopilotProvider, OllamaProvider, OpenAIProvider, createProvider } from "../src/providers/index.js";
import { ClaudeCodeProvider } from "../src/providers/claude-code.js";
import type { CompletionRequest } from "../src/types.js";

test("HTTP providers serialize images as native multimodal content, not base64 text", async () => {
  const req: CompletionRequest = {
    system: "S",
    messages: [{ role: "user", content: "Inspect this", images: [
      { kind: "image", name: "screen.png", mediaType: "image/png", data: "aGk=" },
    ] }],
  };
  const anthropic: any = {};
  await new AnthropicProvider({ apiKey: "k", fetchImpl: fakeFetch({ content: [] }, anthropic) }).complete(req);
  assert.deepEqual(anthropic.body.messages[0].content, [
    { type: "text", text: "Inspect this" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "aGk=" } },
  ]);
  const openai: any = {};
  await new OpenAIProvider({ apiKey: "k", fetchImpl: fakeFetch({ choices: [] }, openai) }).complete(req);
  assert.deepEqual(openai.body.messages[1].content[1], {
    type: "image_url", image_url: { url: "data:image/png;base64,aGk=" },
  });
  const ollama: any = {};
  await new OllamaProvider({ fetchImpl: fakeFetch({ message: { content: "ok" } }, ollama) }).complete(req);
  assert.deepEqual(ollama.body.messages[1], { role: "user", content: "Inspect this", images: ["aGk="] });
  await assert.rejects(new GitHubCopilotProvider().complete(req), /does not support image attachments/);
  await assert.rejects(new ClaudeCodeProvider().complete(req), /does not support image attachments/);
});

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

test("ollama disables extra reasoning for JSON and text completions", async () => {
  const seen: any = {};
  const p = new OllamaProvider({ fetchImpl: fakeFetch({ message: { content: "local" } }, seen) });
  assert.equal(await p.complete({ system: "S", messages: [{ role: "user", content: "U" }], json: true }), "local");
  assert.equal(seen.url, "http://localhost:11434/api/chat");
  assert.equal(seen.body.format, "json");
  assert.equal(seen.body.stream, false);
  assert.equal(seen.body.think, false);

  assert.equal(await p.complete({ system: "S", messages: [{ role: "user", content: "U" }], maxTokens: 512, temperature: 0.2 }), "local");
  assert.equal(seen.body.think, false);
  assert.equal(seen.body.format, undefined);
  assert.deepEqual(seen.body.options, { num_predict: 512, temperature: 0.2 });
});

test("ollama retries once without JSON mode when the model hits the token repeat limit", async () => {
  const bodies: any[] = [];
  const replies = [
    new Response(JSON.stringify({ error: "prediction aborted, token repeat limit reached" }), { status: 500 }),
    new Response(JSON.stringify({ message: { content: '{"ok":true}' } }), { status: 200 }),
  ];
  const fetchImpl = (async (_url: string, init: any) => {
    bodies.push(JSON.parse(init.body));
    return replies.shift()!;
  }) as unknown as typeof fetch;
  const p = new OllamaProvider({ fetchImpl });
  assert.equal(await p.complete({ system: "S", messages: [{ role: "user", content: "U" }], json: true, temperature: 0 }), '{"ok":true}');
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].format, "json");
  assert.equal(bodies[1].format, undefined);
  assert.equal(bodies[1].options.temperature, 0.3);

  // Other errors are not retried.
  let calls = 0;
  const failing = new OllamaProvider({
    fetchImpl: (async () => {
      calls++;
      return new Response('{"error":"model not found"}', { status: 404 });
    }) as unknown as typeof fetch,
  });
  await assert.rejects(failing.complete({ system: "S", messages: [] }), /model not found/);
  assert.equal(calls, 1);
});

test("createProvider picks from env", () => {
  assert.equal(createProvider({}, { ANTHROPIC_API_KEY: "a" }).name, "anthropic");
  assert.equal(createProvider({}, { OPENAI_API_KEY: "o" }).name, "openai");
  assert.equal(createProvider({}, {}).name, "ollama");
  assert.equal(createProvider({}, { PROMPT_PROVIDER: "github-copilot", ANTHROPIC_API_KEY: "a" }).name, "github-copilot");
  assert.throws(() => createProvider({ provider: "anthropic" }, {}), /ANTHROPIC_API_KEY/);
});

test("empty .env values count as unset", () => {
  const p = createProvider({}, { PROMPT_PROVIDER: "", PROMPT_MODEL: "", OPENAI_API_KEY: "o", OPENAI_BASE_URL: "" }) as any;
  assert.equal(p.name, "openai");
  assert.equal(p.opts.model, undefined);
  assert.equal(p.opts.baseUrl, undefined);
});

test("claude-code provider runs `claude -p` with JSON output and no API key", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { spawn } = await import("node:child_process");
  const { ClaudeCodeProvider } = await import("../src/providers/claude-code.js");
  const dir = mkdtempSync(join(tmpdir(), "fake-claude-"));
  const bin = join(dir, "claude.mjs");
  // Fake CLI: echoes back what the provider sent so the test can check stdin, args and environment.
  writeFileSync(
    bin,
    `let input = ""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  const a = process.argv.slice(2);
  const sys = a[a.indexOf("--system-prompt") + 1];
  console.log(JSON.stringify({ type: "result", is_error: false, result: JSON.stringify({ input, sys, hasKey: Boolean(process.env.ANTHROPIC_API_KEY), tools: a[a.indexOf("--tools") + 1], model: a.includes("--model") ? a[a.indexOf("--model") + 1] : null }) }));
});`,
  );
  // Run the fake CLI through Node: Windows cannot execute a shebang script directly, so spawning the file would fail there.
  const spawnWithNode = ((command: string, args: string[], options: any) => {
    assert.equal(command, bin);
    return spawn(process.execPath, [command, ...args], options);
  }) as unknown as typeof spawn;
  process.env.ANTHROPIC_API_KEY = "should-not-leak";
  try {
    const p = new ClaudeCodeProvider({ command: bin, model: "sonnet", spawnImpl: spawnWithNode });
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

test("copilot sends the conversation as text on stdin without enabling tools or passing API credentials", async () => {
  let cwd: string | undefined;
  const provider = new GitHubCopilotProvider({
    command: "test-copilot",
    model: "test-model",
    spawnImpl: (command, args, options) => {
      assert.equal(command, "test-copilot");
      assert.ok(args.includes("--model=test-model"));
      assert.ok(args.some((arg) => arg.startsWith("--available-tools=")));
      assert.ok(args.includes("--disable-builtin-mcps"));
      assert.ok(!args.some((arg) => arg.startsWith("--allow-")));
      assert.ok(!Object.hasOwn(options.env ?? {}, "OPENAI_API_KEY"));
      assert.ok(!Object.hasOwn(options.env ?? {}, "COPILOT_GITHUB_TOKEN"));
      assert.equal(typeof options.cwd, "string");
      if (typeof options.cwd === "string") cwd = options.cwd;
      return spawn(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], options);
    },
  });
  const messages = [
    { role: "user", content: 'Keep "@example"\nand newline' },
    { role: "assistant", content: "Previous reply" },
  ] as const;
  const out = await provider.complete({ system: "Instructions", messages: [...messages], json: true });
  assert.doesNotMatch(out, /@example/);
  const request = JSON.parse(out.slice(out.indexOf("\n") + 1));
  assert.deepEqual(request.messages, messages);
  assert.match(request.system, /^Instructions[\s\S]*single JSON object/);
  assert.ok(cwd);
  await assert.rejects(access(cwd), { code: "ENOENT" });
});

test("copilot reports a missing CLI, failure even with stdout, and an empty reply", async () => {
  const req = { system: "S", messages: [] };
  await assert.rejects(
    new GitHubCopilotProvider({ command: "prompt-improver-missing-copilot" }).complete(req),
    /not installed or not on PATH/,
  );
  const run = (script: string) => new GitHubCopilotProvider({
    spawnImpl: (_command, _args, options) => spawn(process.execPath, ["-e", script], options),
  });
  await assert.rejects(run("process.exitCode = 127").complete(req), /COPILOT_CLI_PATH/);
  await assert.rejects(run("console.log('not a reply'); process.exitCode = 1").complete(req), /failed \(exit 1\)/);
  await assert.rejects(run("process.stdin.resume()").complete(req), /empty response/);
});

test("copilot passes reasoning effort only with an explicit model, and a request effort wins", async () => {
  const seen: string[][] = [];
  const make = (opts: { model?: string; reasoningEffort?: "low" | "medium" }) => new GitHubCopilotProvider({
    ...opts,
    spawnImpl: (_command, args, options) => {
      seen.push(args);
      return spawn(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], options);
    },
  });
  const req = { system: "S", messages: [] };
  await make({ model: "m", reasoningEffort: "medium" }).complete(req);
  await make({ model: "m", reasoningEffort: "medium" }).complete({ ...req, effort: "low" });
  // The CLI rejects an effort level when the model is "auto", so it is left out without a model.
  await make({ reasoningEffort: "medium" }).complete({ ...req, effort: "low" });
  assert.ok(seen[0].includes("--reasoning-effort=medium"));
  assert.ok(seen[1].includes("--reasoning-effort=low"));
  assert.ok(!seen[2].some((a) => a.startsWith("--reasoning-effort")));
});

test("createProvider reads PROMPT_REASONING_EFFORT and rejects unknown levels", () => {
  const env = { PROMPT_PROVIDER: "github-copilot", PROMPT_MODEL: "m" };
  assert.equal((createProvider({}, { ...env, PROMPT_REASONING_EFFORT: "low" }) as any).opts.reasoningEffort, "low");
  assert.equal((createProvider({}, { ...env, PROMPT_REASONING_EFFORT: "" }) as any).opts.reasoningEffort, undefined);
  assert.throws(() => createProvider({}, { ...env, PROMPT_REASONING_EFFORT: "fast" }), /PROMPT_REASONING_EFFORT/);
});

test("copilot times out when the CLI does not finish", async () => {
  const provider = new GitHubCopilotProvider({
    timeoutMs: 50,
    spawnImpl: (_command, _args, options) => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], options),
  });
  await assert.rejects(provider.complete({ system: "S", messages: [] }), /took too long/);
});
