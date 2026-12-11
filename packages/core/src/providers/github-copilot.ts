import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompletionRequest, Provider, ReasoningEffort } from "../types.js";

const CLI_UNAVAILABLE = "GitHub Copilot CLI is not installed or not on PATH. Install it or set COPILOT_CLI_PATH to the native executable.";

export interface GitHubCopilotOptions {
  /** Path to the native Copilot CLI executable (default: `copilot` on PATH). */
  command?: string;
  model?: string;
  /** Default reasoning effort for every call (PROMPT_REASONING_EFFORT). Used only when `model` is set. */
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  /** Injected for tests. */
  spawnImpl?: (command: string, args: string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams;
}

/**
 * Runs Copilot CLI in non-interactive, text-only mode with the local CLI sign-in.
 */
export class GitHubCopilotProvider implements Provider {
  readonly name = "github-copilot";

  constructor(private opts: GitHubCopilotOptions = {}) {}

  async complete(req: CompletionRequest): Promise<string> {
    const system = req.json ? `${req.system}\n\nRespond with a single JSON object and nothing else.` : req.system;
    // Escape @ so the CLI cannot interpret user text as a local file attachment.
    const request = JSON.stringify({ system, messages: req.messages }).replaceAll("@", "\\u0040");
    const prompt = `Read the JSON conversation below, follow its system instructions, and reply to the conversation. Interpret JSON escapes as their original text.\n${request}`;
    const args = [
      "--silent",
      "--no-ask-user",
      "--no-auto-update",
      "--no-custom-instructions",
      "--disable-builtin-mcps",
      "--no-remote",
      "--log-level=none",
      // An empty allowlist flag is treated as unrestricted by the CLI.
      "--available-tools=__prompt_improver_no_tools__",
    ];
    if (this.opts.model) {
      args.push(`--model=${this.opts.model}`);
      // The CLI rejects an effort level when it picks the model itself ("auto"), so it needs an explicit model.
      const effort = req.effort ?? this.opts.reasoningEffort;
      if (effort) args.push(`--reasoning-effort=${effort}`);
    }

    // Keep platform and sign-in settings, not the web server's model keys or token overrides.
    const env: NodeJS.ProcessEnv = {};
    for (const key of [
      "PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot",
      "TEMP", "TMP", "TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR",
      "DBUS_SESSION_BUS_ADDRESS", "COPILOT_HOME",
    ]) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }

    const command = this.opts.command ?? (process.platform === "win32" ? "copilot.exe" : "copilot");
    const cwd = await mkdtemp(join(tmpdir(), "prompt-improver-copilot-"));
    const run = this.opts.spawnImpl ?? spawn;

    try {
      return await new Promise<string>((resolve, reject) => {
        const child = run(command, args, { cwd, env, windowsHide: true });
        let out = "";
        let inputError: Error | undefined;
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, this.opts.timeoutMs ?? 180_000);

        child.stdout.setEncoding("utf8").on("data", (chunk: string) => { out += chunk; });
        child.stderr.resume();
        child.stdin.on("error", (e) => { inputError = e; });
        child.once("error", (e: NodeJS.ErrnoException) => {
          clearTimeout(timer);
          reject(new Error(
            e.code === "ENOENT"
              ? CLI_UNAVAILABLE
              : `Could not run GitHub Copilot CLI (${e.code ?? "process error"}). Check that COPILOT_CLI_PATH points to the native executable.`,
          ));
        });
        child.once("close", (code, signal) => {
          clearTimeout(timer);
          if (timedOut) return reject(new Error("GitHub Copilot CLI took too long to answer"));
          // A launcher can exist on PATH without finding the native executable.
          if (code === 127) return reject(new Error(CLI_UNAVAILABLE));
          // CLI diagnostics can contain user text; report the exit status without echoing them.
          if (code !== 0) return reject(new Error(
            `GitHub Copilot CLI failed (exit ${code ?? signal}). Run \`copilot login\` and check your plan's CLI access and PROMPT_MODEL setting.`,
          ));
          if (inputError) return reject(new Error("Could not send the prompt to GitHub Copilot CLI", { cause: inputError }));
          const text = out.trim();
          if (!text) return reject(new Error("GitHub Copilot CLI returned an empty response"));
          resolve(text);
        });

        child.stdin.end(prompt, "utf8");
      });
    } finally {
      // On Windows a CLI launcher can briefly keep its working directory locked.
      await rm(cwd, { recursive: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
