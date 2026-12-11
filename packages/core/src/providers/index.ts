import type { Provider } from "../types.js";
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

export type ProviderName = "anthropic" | "claude-code" | "github-copilot" | "openai" | "ollama";

export interface ProviderConfig {
  provider?: ProviderName;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
}

/**
 * Build a provider from explicit config, falling back to environment variables:
 * PROMPT_PROVIDER, PROMPT_MODEL, ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENAI_BASE_URL,
 * OLLAMA_HOST, CLAUDE_CODE_PATH, COPILOT_CLI_PATH.
 * With no provider named, picks Anthropic if its key is set, then OpenAI, then Ollama.
 */
export function createProvider(cfg: ProviderConfig = {}, rawEnv: Record<string, string | undefined> = process.env): Provider {
  // Treat empty values (e.g. `PROMPT_MODEL=` in .env) as unset.
  const v = (x: string | undefined) => (x && x.trim() ? x.trim() : undefined);
  const env = (k: string) => v(rawEnv[k]);
  const name = (v(cfg.provider) ??
    env("PROMPT_PROVIDER") ??
    (env("ANTHROPIC_API_KEY") ? "anthropic" : env("OPENAI_API_KEY") ? "openai" : "ollama")) as ProviderName;
  const model = v(cfg.model) ?? env("PROMPT_MODEL");
  switch (name) {
    case "anthropic":
      return new AnthropicProvider({ apiKey: v(cfg.apiKey) ?? env("ANTHROPIC_API_KEY") ?? "", model, baseUrl: v(cfg.baseUrl) });
    case "claude-code":
      return new ClaudeCodeProvider({ model, command: env("CLAUDE_CODE_PATH") });
    case "github-copilot":
      return new GitHubCopilotProvider({ model, command: env("COPILOT_CLI_PATH") });
    case "openai":
      return new OpenAIProvider({ apiKey: v(cfg.apiKey) ?? env("OPENAI_API_KEY") ?? "", model, baseUrl: v(cfg.baseUrl) ?? env("OPENAI_BASE_URL") });
    case "ollama":
      return new OllamaProvider({ model, baseUrl: v(cfg.baseUrl) ?? env("OLLAMA_HOST") });
    default:
      throw new Error(`Unknown provider "${name}". Use anthropic, claude-code, github-copilot, openai or ollama.`);
  }
}
