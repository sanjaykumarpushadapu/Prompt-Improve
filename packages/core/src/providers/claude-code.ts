import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import type { CompletionRequest, Provider } from "../types.js";
import { assertImageSupport } from "../attachments.js";

/** Settings for the Claude Code CLI provider. */
export interface ClaudeCodeOptions {
  /** Path to the `claude` executable (default: `claude` on PATH). */
  command?: string;
  /** Model alias or id, e.g. "sonnet" or "opus". Default: Claude Code's own default. */
  model?: string;
  /** Kill the CLI and reject after this long (default 180 s). */
  timeoutMs?: number;
  /** Injected for tests. */
  spawnImpl?: typeof spawn;
}

/**
 * Uses the locally installed Claude Code CLI (`claude -p`) as the engine.
 * Runs on your Claude subscription (Pro/Max) when Claude Code is signed in with it,
 * so no API key is needed. Usage counts against your plan's limits.
 */
export class ClaudeCodeProvider implements Provider {
  readonly name = "claude-code";
  constructor(private opts: ClaudeCodeOptions = {}) {}

  /**
   * Run one `claude -p` process per call (process start-up adds noticeable latency per call).
   * `maxTokens`, `temperature` and `effort` are not passed to the CLI.
   * Rejects when the CLI is missing, times out, prints non-JSON output, or reports an error.
   */
  async complete(req: CompletionRequest): Promise<string> {
    assertImageSupport(this, req.messages.some((message) => Boolean(message.images?.length)));
    const system = req.json ? `${req.system}\n\nRespond with a single JSON object and nothing else.` : req.system;
    // The CLI takes a single prompt on stdin, so earlier turns are flattened into one transcript.
    const prompt = req.messages.map((m) => (m.role === "user" ? m.content : `Assistant: ${m.content}`)).join("\n\n");
    // JSON output gives a parseable envelope; tools, MCP servers and session files are disabled because
    // this is a pure text completion and must not act on the machine.
    const args = [
      "-p",
      "--output-format", "json",
      "--system-prompt", system,
      "--tools", "",
      "--strict-mcp-config",
      "--no-session-persistence",
    ];
    if (this.opts.model) args.push("--model", this.opts.model);

    // Without an API key in its environment, Claude Code uses your signed-in Claude plan.
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;

    const run = this.opts.spawnImpl ?? spawn;
    return new Promise((resolve, reject) => {
      // Run from the temp dir so the CLI does not pick up project files or instructions from the server's cwd.
      const child = run(this.opts.command ?? "claude", args, { cwd: tmpdir(), env, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("Claude Code took too long to answer"));
      }, this.opts.timeoutMs ?? 180_000);
      child.stdout!.on("data", (d) => (out += d));
      child.stderr!.on("data", (d) => (err += d));
      child.on("error", (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(
          new Error(
            e.code === "ENOENT"
              ? "Claude Code is not installed or not on PATH. Install it (https://claude.com/claude-code), run `claude` once to sign in, or set CLAUDE_CODE_PATH in .env."
              : `Could not start Claude Code: ${e.message}`,
          ),
        );
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        // Non-JSON stdout means the CLI failed before answering (sign-in, crash); show stderr for diagnosis.
        let data: any;
        try {
          data = JSON.parse(out);
        } catch {
          return reject(new Error(`Claude Code failed (exit ${code}): ${(err || out).trim().slice(0, 400)}`));
        }
        if (data.is_error) return reject(new Error(`Claude Code error: ${String(data.result ?? data.subtype ?? "unknown").slice(0, 400)}`));
        resolve(String(data.result ?? ""));
      });
      child.stdin!.end(prompt);
    });
  }
}
