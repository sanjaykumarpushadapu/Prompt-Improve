import { REASONING_EFFORTS, type Provider, type ReasoningEffort } from "../types.js";
import { AnthropicProvider } from "./anthropic.js";
import { ClaudeCodeProvider } from "./claude-code.js";
import { GitHubCopilotProvider } from "./github-copilot.js";
import { OllamaProvider } from "./ollama.js";
import { OpenAIProvider } from "./openai.js";

export * from "./anthropic.js";
export * from "./openai.js";
export * from "./ollama.js";
export * from "./claude-code.js";
export * from "./github-copilot.js";

/** Provider ids accepted in config and PROMPT_PROVIDER. */
export type ProviderName = "anthropic" | "claude-code" | "github-copilot" | "openai" | "ollama";

/** Explicit provider settings; each unset or blank field falls back to its environment variable. */
export interface ProviderConfig {
  provider?: ProviderName;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  reasoningEffort?: ReasoningEffort;
}

/**
 * Build a provider from explicit config, falling back to environment variables:
 * PROMPT_PROVIDER, PROMPT_MODEL, PROMPT_REASONING_EFFORT, ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENAI_BASE_URL,
 * OLLAMA_HOST, CLAUDE_CODE_PATH, COPILOT_CLI_PATH.
 * With no provider named, picks Anthropic if its key is set, then OpenAI, then Ollama.
 * @throws Error for an unknown provider or reasoning effort, or a missing API key for anthropic/openai.
 */
export function createProvider(cfg: ProviderConfig = {}, rawEnv: Record<string, string | undefined> = process.env): Provider {
  // Treat empty values (e.g. `PROMPT_MODEL=` in .env) as unset.
  const v = (x: string | undefined) => (x && x.trim() ? x.trim() : undefined);
  const env = (k: string) => v(rawEnv[k]);
  const name = (v(cfg.provider) ??
    env("PROMPT_PROVIDER") ??
    (env("ANTHROPIC_API_KEY") ? "anthropic" : env("OPENAI_API_KEY") ? "openai" : "ollama")) as ProviderName;
  const model = v(cfg.model) ?? env("PROMPT_MODEL");
  const effort = v(cfg.reasoningEffort) ?? env("PROMPT_REASONING_EFFORT");
  // Validate early so a typo in .env fails at startup rather than on the first CLI call.
  if (effort && !(REASONING_EFFORTS as readonly string[]).includes(effort)) {
    throw new Error(`Unknown PROMPT_REASONING_EFFORT "${effort}". Use one of: ${REASONING_EFFORTS.join(", ")}.`);
  }
  const reasoningEffort = effort as ReasoningEffort | undefined;
  // Only the Copilot CLI provider uses the reasoning effort; the API key is passed as "" when missing
  // so the provider constructor raises its own "Missing ..._API_KEY" error.
  switch (name) {
    case "anthropic":
      return new AnthropicProvider({ apiKey: v(cfg.apiKey) ?? env("ANTHROPIC_API_KEY") ?? "", model, baseUrl: v(cfg.baseUrl) });
    case "claude-code":
      return new ClaudeCodeProvider({ model, command: env("CLAUDE_CODE_PATH") });
    case "github-copilot":
      return new GitHubCopilotProvider({ model, reasoningEffort, command: env("COPILOT_CLI_PATH") });
    case "openai":
      return new OpenAIProvider({ apiKey: v(cfg.apiKey) ?? env("OPENAI_API_KEY") ?? "", model, baseUrl: v(cfg.baseUrl) ?? env("OPENAI_BASE_URL") });
    case "ollama":
      return new OllamaProvider({ model, baseUrl: v(cfg.baseUrl) ?? env("OLLAMA_HOST") });
    default:
      throw new Error(`Unknown provider "${name}". Use anthropic, claude-code, github-copilot, openai or ollama.`);
  }
}
