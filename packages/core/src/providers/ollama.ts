import type { CompletionRequest, Provider } from "../types.js";
import { postJson } from "./http.js";

export interface OllamaOptions {
  model?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export const DEFAULT_OLLAMA_MODEL = "qwen3:8b";

export class OllamaProvider implements Provider {
  readonly name = "ollama";
  constructor(private opts: OllamaOptions = {}) {}

  async complete(req: CompletionRequest): Promise<string> {
    const body: Record<string, unknown> = {
      model: this.opts.model ?? DEFAULT_OLLAMA_MODEL,
      messages: [{ role: "system", content: req.system }, ...req.messages],
      stream: false,
      // Qwen3 otherwise generates a separate reasoning trace that the app never uses.
      think: false,
      options: { num_predict: req.maxTokens ?? 4096, ...(req.temperature !== undefined ? { temperature: req.temperature } : {}) },
    };
    if (req.json) body.format = "json";
    const data = await postJson(`${this.opts.baseUrl ?? "http://localhost:11434"}/api/chat`, body, {}, this.opts.fetchImpl);
    return data.message?.content ?? "";
  }
}
