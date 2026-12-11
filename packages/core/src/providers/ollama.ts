import type { CompletionRequest, Provider } from "../types.js";
import { postJson } from "./http.js";

/** Settings for a local or remote Ollama server. `fetchImpl` is injected by tests. */
export interface OllamaOptions {
  model?: string;
  /** Ollama server URL (default http://localhost:11434, or OLLAMA_HOST). */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/** Model used when neither the config nor PROMPT_MODEL names one. */
export const DEFAULT_OLLAMA_MODEL = "qwen3:8b";

/** Calls Ollama's `/api/chat` endpoint (non-streaming). No API key; ignores `req.effort`. */
export class OllamaProvider implements Provider {
  readonly name = "ollama";
  readonly supportsImages = true;
  constructor(private opts: OllamaOptions = {}) {}

  /**
   * Send one chat request and return the message text (empty string if missing).
   * May make a second call when Ollama aborts on a token-repeat loop (see below).
   */
  async complete(req: CompletionRequest): Promise<string> {
    const body: Record<string, unknown> = {
      model: this.opts.model ?? DEFAULT_OLLAMA_MODEL,
      messages: [{ role: "system", content: req.system }, ...req.messages.map(({ role, content, images }) => ({
        role, content, ...(images?.length ? { images: images.map((image) => image.data) } : {}),
      }))],
      stream: false,
      // Qwen3 otherwise generates a separate reasoning trace that the app never uses.
      think: false,
      options: { num_predict: req.maxTokens ?? 4096, ...(req.temperature !== undefined ? { temperature: req.temperature } : {}) },
    };
    if (req.json) body.format = "json";
    const url = `${this.opts.baseUrl ?? "http://localhost:11434"}/api/chat`;
    try {
      const data = await postJson(url, body, {}, this.opts.fetchImpl);
      return data.message?.content ?? "";
    } catch (e: any) {
      // Only the token-repeat abort is retried; other errors (server down, bad model) propagate unchanged.
      if (!/token repeat limit/i.test(String(e?.message))) throw e;
      // Ollama aborts when the model loops on one token, mostly under strict JSON mode at low temperature.
      // Retry once without the JSON grammar (callers already extract JSON from free text) and with a little
      // randomness so the model is unlikely to fall into the same loop.
      const { format: _format, ...retry } = body;
      const options = body.options as Record<string, unknown>;
      retry.options = { ...options, temperature: Math.max(Number(options.temperature ?? 0), 0.3), repeat_penalty: 1.1 };
      const data = await postJson(url, retry, {}, this.opts.fetchImpl);
      return data.message?.content ?? "";
    }
  }
}
