import type { CompletionRequest, Provider } from "../types.js";
import { postJson } from "./http.js";

export interface AnthropicOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";

export class AnthropicProvider implements Provider {
  readonly name = "anthropic";
  constructor(private opts: AnthropicOptions) {
    if (!opts.apiKey) throw new Error("Missing ANTHROPIC_API_KEY");
  }

  async complete(req: CompletionRequest): Promise<string> {
    const body: Record<string, unknown> = {
      model: this.opts.model ?? DEFAULT_ANTHROPIC_MODEL,
      max_tokens: req.maxTokens ?? 4096,
      system: req.json ? `${req.system}\n\nRespond with a single JSON object and nothing else.` : req.system,
      messages: req.messages,
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    const data = await postJson(
      `${this.opts.baseUrl ?? "https://api.anthropic.com"}/v1/messages`,
      body,
      { "x-api-key": this.opts.apiKey, "anthropic-version": "2023-06-01" },
      this.opts.fetchImpl,
    );
    return (data.content ?? [])
      .filter((b: any) => b.type === "text")
      .map((b: any) => b.text)
      .join("");
  }
}
