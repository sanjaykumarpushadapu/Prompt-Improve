import type { CompletionRequest, Provider } from "../types.js";
import { postJson } from "./http.js";

/** Settings for an OpenAI-compatible Chat Completions endpoint. `fetchImpl` is injected by tests. */
export interface OpenAIOptions {
  apiKey: string;
  model?: string;
  /** Any OpenAI-compatible endpoint (OpenAI, Azure-compatible gateways, LM Studio, vLLM...). */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/** Model used when neither the config nor PROMPT_MODEL names one. */
export const DEFAULT_OPENAI_MODEL = "gpt-5";

/**
 * Calls `/chat/completions` over plain `fetch` (no SDK). Ignores `req.effort`.
 * @throws Error from the constructor when no API key is given.
 */
export class OpenAIProvider implements Provider {
  readonly name = "openai";
  readonly supportsImages = true;
  constructor(private opts: OpenAIOptions) {
    if (!opts.apiKey) throw new Error("Missing OPENAI_API_KEY");
  }

  /** Send one completion request and return the first choice's text (empty string if missing). */
  async complete(req: CompletionRequest): Promise<string> {
    // The system prompt goes in as the first message; `max_completion_tokens` is the newer name that
    // reasoning models require instead of `max_tokens`.
    const body: Record<string, unknown> = {
      model: this.opts.model ?? DEFAULT_OPENAI_MODEL,
      messages: [{ role: "system", content: req.system }, ...req.messages.map(({ role, content, images }) => ({
        role,
        content: images?.length ? [
          { type: "text", text: content },
          ...images.map((image) => ({
            type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.data}` },
          })),
        ] : content,
      }))],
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
