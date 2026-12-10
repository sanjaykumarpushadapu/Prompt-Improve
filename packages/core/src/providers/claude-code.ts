import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import type { CompletionRequest, Provider } from "../types.js";

export interface ClaudeCodeOptions {
  /** Path to the `claude` executable (default: `claude` on PATH). */
  command?: string;
  /** Model alias or id, e.g. "sonnet" or "opus". Default: Claude Code's own default. */
  model?: string;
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

  complete(req: CompletionRequest): Promise<string> {
    const system = req.json ? `${req.system}\n\nRespond with a single JSON object and nothing else.` : req.system;
    const prompt = req.messages.map((m) => (m.role === "user" ? m.content : `Assistant: ${m.content}`)).join("\n\n");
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
