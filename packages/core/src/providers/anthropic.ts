import type { CompletionRequest, Provider } from "../types.js";
import { postJson } from "./http.js";

/** Settings for the Anthropic Messages API provider. `fetchImpl` is injected by tests. */
export interface AnthropicOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/** Model used when neither the config nor PROMPT_MODEL names one. */
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";

/**
 * Calls the Anthropic Messages API over plain `fetch` (no SDK). Ignores `req.effort`.
 * @throws Error from the constructor when no API key is given, so misconfiguration fails at startup.
 */
export class AnthropicProvider implements Provider {
  readonly name = "anthropic";
  readonly supportsImages = true;
  constructor(private opts: AnthropicOptions) {
    if (!opts.apiKey) throw new Error("Missing ANTHROPIC_API_KEY");
  }

  /** Send one completion request and return the concatenated text blocks (empty string if there are none). */
  async complete(req: CompletionRequest): Promise<string> {
    // The Messages API has no JSON response mode, so JSON requests get an extra system instruction instead.
    const body: Record<string, unknown> = {
      model: this.opts.model ?? DEFAULT_ANTHROPIC_MODEL,
      max_tokens: req.maxTokens ?? 4096,
      system: req.json ? `${req.system}\n\nRespond with a single JSON object and nothing else.` : req.system,
      messages: req.messages.map(({ role, content, images }) => ({
        role,
        content: images?.length ? [
          { type: "text", text: content },
          ...images.map((image) => ({
            type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data },
          })),
        ] : content,
      })),
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    const data = await postJson(
      `${this.opts.baseUrl ?? "https://api.anthropic.com"}/v1/messages`,
      body,
      { "x-api-key": this.opts.apiKey, "anthropic-version": "2023-06-01" },
      this.opts.fetchImpl,
    );
    // Keep only text blocks; other content block types carry no answer text.
    return (data.content ?? [])
      .filter((b: any) => b.type === "text")
      .map((b: any) => b.text)
      .join("");
  }
}
