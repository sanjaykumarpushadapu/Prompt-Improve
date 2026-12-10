import type { CompletionRequest, Provider } from "../types.js";
import { postJson } from "./http.js";

export interface OpenAIOptions {
  apiKey: string;
  model?: string;
  /** Any OpenAI-compatible endpoint (OpenAI, Azure-compatible gateways, LM Studio, vLLM...). */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export const DEFAULT_OPENAI_MODEL = "gpt-5";

export class OpenAIProvider implements Provider {
  readonly name = "openai";
  constructor(private opts: OpenAIOptions) {
    if (!opts.apiKey) throw new Error("Missing OPENAI_API_KEY");
  }

  async complete(req: CompletionRequest): Promise<string> {
    const body: Record<string, unknown> = {
      model: this.opts.model ?? DEFAULT_OPENAI_MODEL,
      messages: [{ role: "system", content: req.system }, ...req.messages],
      max_completion_tokens: req.maxTokens ?? 4096,
    };
    if (req.json) body.response_format = { type: "json_object" };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    const data = await postJson(
      `${this.opts.baseUrl ?? "https://api.openai.com/v1"}/chat/completions`,
      body,
      { authorization: `Bearer ${this.opts.apiKey}` },
      this.opts.fetchImpl,
    );
    return data.choices?.[0]?.message?.content ?? "";
  }
}
