import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ATTACHMENT_LIMITS, AttachmentError, processAttachments } from "./attachments.js";
import {
  PromptEngine,
  TARGETS,
  TARGET_IDS,
  EventStore,
  InstructionStore,
  buildHistory,
  computeMetrics,
  createProvider,
  scoreWithRubric,
  selectExamples,
  editRatio,
  loadEnv,
  rephraseText,
  scorePrompt,
  scoreRephrase,
  summarize,
  isTargetId,
  normalizeAnalysis,
  type FeedbackEvent,
  type Analysis,
  type Mode,
  type TargetId,
  type Attachment,
} from "@prompt-improver/core";

// Load .env before reading any setting below; returns the path of the file used, or undefined.
const envFile = loadEnv();
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";
// Feedback log (JSON Lines). Lives next to .env by default: <project>/data/events.jsonl
const events = new EventStore(process.env.EVENTS_FILE || join(envFile ? dirname(envFile) : process.cwd(), "data", "events.jsonl"));
// Instruction versions learned by the refinement job (npm run refine). Lives next to the event log.
const instructions = new InstructionStore(process.env.INSTRUCTIONS_FILE || join(dirname(events.file), "instructions.json"));
// Rubric-score every improved prompt in the background (one extra model call). RUBRIC_SCORING=off disables it.
const RUBRIC_SCORING = (process.env.RUBRIC_SCORING ?? "on").toLowerCase() !== "off";
// Built web app, served in production; resolved from this file so the cwd does not matter.
const WEB_DIST = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../web/dist");

/** Write a JSON response with the given status. */
function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/**
 * Read and parse a JSON request body. An empty body becomes `{}`.
 * The default limit is 2 MB; attachment routes allow 22 MB for base64 expansion.
 * @throws A 413 error for oversized bodies, or a parse error for invalid JSON.
 */
async function readBody(req: IncomingMessage, maxBytes = 2_000_000): Promise<any> {
  req.setEncoding("utf8");
  let data = "";
  let bytes = 0;
  for await (const chunk of req) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > maxBytes) throw new AttachmentError("Request too large", 413);
    data += chunk;
  }
  return data ? JSON.parse(data) : {};
}

// The prompt is formatted for the same tool family that PROMPT_PROVIDER uses, so one setting drives both.
// Providers not listed here fall back to the "generic" target.
const PROVIDER_TARGETS: Record<string, TargetId> = {
  ollama: "local",
  anthropic: "claude",
  openai: "chatgpt",
  "claude-code": "claude-code",
  "github-copilot": "github-copilot",
};

/**
 * Tool manifest returned by `GET /api/agent`, so external agents can discover the HTTP tools.
 * Every tool replies with one `toolResponse` envelope: `completed`, `needs_input` (improve with
 * `clarify: "ask"` only) or `failed`. Keep the schemas in step with the validation in the handlers.
 */
const AGENT_MANIFEST = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  protocolVersion: "1.0",
  name: "Prompt Improver",
  description: "Improves prompts and text, and scores prompt quality.",
  autonomy: "bounded",
  $defs: {
    toolResponse: {
      oneOf: [
        {
          type: "object",
          properties: {
            status: { const: "completed" },
            runId: { type: "string" },
            result: { type: "object" },
          },
          required: ["status", "result"],
        },
        {
          type: "object",
          properties: {
            status: { const: "needs_input" },
            analysis: { type: "object" },
            questions: { type: "array", items: { type: "object" } },
          },
          required: ["status", "analysis", "questions"],
        },
        {
          type: "object",
          properties: {
            status: { const: "failed" },
            error: {
              type: "object",
              properties: { code: { type: "string" }, message: { type: "string" } },
              required: ["code", "message"],
            },
          },
          required: ["status", "error"],
        },
      ],
    },
  },
  tools: [
    {
      name: "improve_prompt",
      method: "POST",
      endpoint: "/api/agent/improve",
      inputSchema: {
        type: "object",
        properties: {
          input: { type: "string", description: "The rough request to turn into a prompt." },
          target: { type: "string", enum: TARGET_IDS },
          mode: { type: "string", enum: ["quick", "guided", "expert"] },
          clarify: { type: "string", enum: ["ask", "use_defaults", "never"], default: "use_defaults" },
          context: { type: "string" },
          attachments: {
            type: "array", maxItems: ATTACHMENT_LIMITS.maxFiles,
            description: "In-memory files: 5 MB each, 15 MB total. Resend on clarification requests.",
            items: {
              type: "object",
              properties: { name: { type: "string" }, mediaType: { type: "string" }, data: { type: "string", contentEncoding: "base64" } },
              required: ["name", "mediaType", "data"],
            },
          },
          answers: { type: "object", additionalProperties: { type: "string" } },
        },
        required: ["input"],
      },
      outputSchema: { $ref: "#/$defs/toolResponse" },
    },
    {
      name: "rephrase_text",
      method: "POST",
      endpoint: "/api/agent/rephrase",
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string" },
          rephrase: { type: "boolean", default: true },
        },
        required: ["text"],
      },
      outputSchema: { $ref: "#/$defs/toolResponse" },
    },
    {
      name: "score_prompt",
      method: "POST",
      endpoint: "/api/agent/score",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
      outputSchema: { $ref: "#/$defs/toolResponse" },
    },
  ],
} as const;

/**
 * Agent tool endpoints share the handlers of the web app routes. The handlers check
 * `agentRoute` to add stricter validation and wrap replies in the agent envelope.
 */
const AGENT_ROUTE_ALIASES: Record<string, string> = {
  "/api/agent/improve": "/api/improve",
  "/api/agent/rephrase": "/api/proofread",
  "/api/agent/score": "/api/score",
};

/**
 * Creates the configured provider and engine, and resolves the target format from the provider.
 * Called per request, so a misconfigured provider fails that request instead of server startup.
 * @throws When the provider is misconfigured (for example a missing API key).
 */
function engineFor(attachments: Attachment[] = []) {
  const provider = createProvider();
  if (attachments.some((attachment) => attachment.kind === "image") && !provider.supportsImages) {
    throw new AttachmentError(`${provider.name} does not support image attachments. Use a vision-capable HTTP model or attach document text.`);
  }
  const target = PROVIDER_TARGETS[provider.name] ?? "generic";
  return { provider, engine: new PromptEngine(provider), target };
}

/** Content types for the static files Vite emits; anything else is served as a binary download type. */
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

/**
 * Serve a file from the built web app. Unknown paths get `index.html` (single-page app
 * fallback); 404 JSON when the app has not been built; 403 for paths escaping `WEB_DIST`.
 */
async function serveStatic(req: IncomingMessage, res: ServerResponse) {
  const urlPath = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  const file = normalize(join(WEB_DIST, urlPath === "/" ? "index.html" : urlPath));
  // Path traversal guard: after normalizing, the file must still be inside WEB_DIST.
  if (!file.startsWith(WEB_DIST)) return send(res, 403, { error: "Forbidden" });
  try {
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    // Missing file: let the client-side app handle the path.
    try {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(await readFile(join(WEB_DIST, "index.html")));
    } catch {
      send(res, 404, { error: "Web app not built. Run `npm run build` or use `npm run dev`." });
    }
  }
}

/**
 * Single request handler with manual routing. Agent tool paths are mapped onto the shared
 * handlers via `AGENT_ROUTE_ALIASES`; any thrown error ends up in the catch at the bottom.
 */
const server = createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  // Agent callers get stricter validation and the `{ status, ... }` envelope instead of the web app's shapes.
  const agentRoute = path === "/api/agent" || path.startsWith("/api/agent/");
  const apiPath = AGENT_ROUTE_ALIASES[path] ?? path;
  try {
    // GET /api/agent: the tool manifest for agent discovery. Never fails.
    if (req.method === "GET" && path === "/api/agent") {
      return send(res, 200, AGENT_MANIFEST);
    }
    // GET /api/config: provider name, setup error, health, model, which API keys are set (booleans
    // only, never the keys) and the target list. Always 200; problems are reported in the body.
    if (req.method === "GET" && path === "/api/config") {
      let provider = process.env.PROMPT_PROVIDER || "ollama";
      let setupError: string | null = null;
      let healthy = false;
      let supportsImages = false;
      try {
        const configuredProvider = createProvider();
        provider = configuredProvider.name;
        supportsImages = configuredProvider.supportsImages === true;
        // Ollama runs as a separate local service, so probe it (3 s timeout); hosted and CLI
        // providers count as healthy once they are configured.
        if (provider === "ollama") {
          const baseUrl = process.env.OLLAMA_HOST || "http://localhost:11434";
          try {
            const response = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
            healthy = response.ok;
          } catch {
            healthy = false;
          }
        } else {
          healthy = !setupError;
        }
      } catch (e: any) {
        // createProvider threw (e.g. missing key): show the UI a fix-it message instead of failing.
        setupError = `${e.message}. Add it to your .env file and restart.`;
      }
      return send(res, 200, {
        provider,
        setupError,
        healthy,
        attachments: { ...ATTACHMENT_LIMITS, supportsImages },
        model: process.env.PROMPT_MODEL || null,
        keys: { anthropic: Boolean(process.env.ANTHROPIC_API_KEY), openai: Boolean(process.env.OPENAI_API_KEY) },
        targets: TARGET_IDS.map((id) => ({ id, label: TARGETS[id].label })),
      });
    }
    // POST /api/score and /api/agent/score: offline heuristic score of `text` (no model call).
    // Web callers get the raw score; agent callers get 400 `invalid_argument` unless `text` is a string.
    if (req.method === "POST" && apiPath === "/api/score") {
      const body = await readBody(req);
      if (agentRoute && typeof body.text !== "string") {
        return send(res, 400, { status: "failed", error: { code: "invalid_argument", message: "text must be a string." } });
      }
      const result = scorePrompt(String(body.text ?? ""));
      return send(res, 200, agentRoute ? { status: "completed", result } : result);
    }
    // POST /api/analyze: one model call that classifies the request and drafts clarifying questions
    // (none in quick mode, up to 3 otherwise). Returns `{ analysis }`; provider or model errors give 500.
    if (req.method === "POST" && apiPath === "/api/analyze") {
      const body = await readBody(req, 22 * 1024 * 1024);
      const mode = (body.mode ?? "guided") as Mode;
      const attachments = await processAttachments(body.attachments);
      const { engine } = engineFor(attachments);
      const analysis = await engine.analyze(String(body.input ?? ""), mode === "quick" ? 0 : 3, body.context || undefined, attachments);
      return send(res, 200, { analysis });
    }
    // POST /api/improve and /api/agent/improve: run the full pipeline and return the improved prompt
    // with a run `id` (web) or `{ status: "completed", runId, result }` (agent). Agent callers may get
    // `needs_input` with questions (clarify "ask") or 400 `invalid_argument`; other failures give 500.
    // Several model calls per request, plus one background rubric call when RUBRIC_SCORING is on.
    if (req.method === "POST" && apiPath === "/api/improve") {
      const body = await readBody(req, 22 * 1024 * 1024);
      const attachments = await processAttachments(body.attachments);
      const started = Date.now();
      // Agent input validation. The web app is trusted to send well-formed bodies, so these checks
      // only apply to agent routes.
      const clarification = body.clarify ?? "use_defaults";
      if (agentRoute && !["ask", "use_defaults", "never"].includes(clarification)) {
        return send(res, 400, { status: "failed", error: { code: "invalid_argument", message: "clarify must be ask, use_defaults, or never." } });
      }
      const requestedMode = body.mode ?? "guided";
      if (agentRoute && !["quick", "guided", "expert"].includes(requestedMode)) {
        return send(res, 400, { status: "failed", error: { code: "invalid_argument", message: "mode must be quick, guided, or expert." } });
      }
      // clarify "never" forces quick mode, which asks no questions.
      const mode = (agentRoute && clarification === "never" ? "quick" : requestedMode) as Mode;
      if (agentRoute && body.target !== undefined && (typeof body.target !== "string" || !isTargetId(body.target))) {
        return send(res, 400, { status: "failed", error: { code: "invalid_argument", message: "target is not a supported target id." } });
      }
      if (agentRoute && body.context !== undefined && typeof body.context !== "string") {
        return send(res, 400, { status: "failed", error: { code: "invalid_argument", message: "context must be a string." } });
      }
      if (agentRoute && body.analysis !== undefined &&
        (!body.analysis || typeof body.analysis !== "object" || Array.isArray(body.analysis))) {
        return send(res, 400, { status: "failed", error: { code: "invalid_argument", message: "analysis must be an analysis object." } });
      }
      if (agentRoute && body.answers !== undefined &&
        (!body.answers || typeof body.answers !== "object" || Array.isArray(body.answers) ||
          Object.values(body.answers).some((answer) => typeof answer !== "string"))) {
        return send(res, 400, { status: "failed", error: { code: "invalid_argument", message: "answers must map question ids to strings." } });
      }
      if (agentRoute && (typeof body.input !== "string" || !body.input.trim())) {
        return send(res, 400, { status: "failed", error: { code: "invalid_argument", message: "input must be a non-empty string." } });
      }
      const input = String(body.input ?? "");
      const { provider, engine, target: providerTarget } = engineFor(attachments);
      // Only agents may override the target; the web app always uses the provider's target.
      const selectedTarget = agentRoute && typeof body.target === "string" && isTargetId(body.target) ? body.target : providerTarget;
      let analysis = body.analysis as Analysis | undefined;
      const answers = body.answers as Record<string, string> | undefined;
      // clarify "ask": analyze first (or normalize a caller-supplied analysis) and stop with the
      // questions unless at least one non-blank answer was sent. The caller then repeats the
      // request with the analysis and answers.
      if (agentRoute && clarification === "ask") {
        analysis = analysis
          ? normalizeAnalysis(analysis, mode === "quick" ? 0 : 3)
          : await engine.analyze(input, mode === "quick" ? 0 : 3, body.context || undefined, attachments);
        const hasAnswers = answers && Object.values(answers).some((answer) => answer.trim().length > 0);
        if (analysis.questions.length > 0 && !hasAnswers) {
          return send(res, 200, { status: "needs_input", analysis, questions: analysis.questions });
        }
      }
      // Learned state: the active instruction version and few-shot examples from past runs.
      // A broken history or instruction file must never block improving a prompt.
      // Note: the whole event log is read on every request.
      const version = await instructions.active().catch((e) => { console.error("Could not read instructions:", e.message); return null; });
      const history = await events.readAll().then(buildHistory).catch(() => []);
      const result = await engine.improve(input, {
        target: selectedTarget,
        mode,
        context: body.context || undefined,
        attachments,
        analysis,
        answers,
        guidance: version?.guidance || undefined,
        // Examples are chosen after analysis, once the task type is known.
        examples: (a) => selectExamples(history, { target: selectedTarget, taskType: a.taskType, input }),
      });
      const id = randomUUID();
      // Logging must never break the main flow.
      // Not awaited: the response does not wait for the disk write.
      events
        .append({
          type: "improve", id, at: new Date().toISOString(), input: result.input, target: result.target, mode,
          provider: provider.name, taskType: result.analysis.taskType, questions: result.analysis.questions.length,
          answers: result.answers, prompt: result.prompt, before: result.before.score, after: result.after.score,
          ms: Date.now() - started,
          instructionVersion: version?.id ?? "v1",
          ...(result.examples?.length ? { exampleIds: result.examples.map((e) => e.id) } : {}),
        })
        .catch((e) => console.error("Could not write event log:", e.message));
      if (RUBRIC_SCORING) {
        // After the response: grade the prompt with the same model provider. Only the score is logged.
        scoreWithRubric(provider, { input: result.input, target: result.target, prompt: result.prompt })
          .then((s) => events.append({ type: "score", id, at: new Date().toISOString(), scores: s.scores, mean: s.mean, total: s.total, comment: s.comment, judge: provider.name }))
          .catch((e) => console.error("Rubric scoring failed:", e.message));
      }
      // Few-shot examples contain past prompts, so they are never sent to the client.
      const { examples: _examples, ...publicResult } = result;
      return send(res, 200, agentRoute
        ? { status: "completed", runId: id, result: publicResult }
        : { ...publicResult, id });
    }
    // POST /api/revise: one model call that rewrites a generated prompt from the person's feedback.
    // Body: input (the request used for the run), prompt (current prompt), feedback, optional id of the
    // revised run, analysis, answers, context and attachments. Returns the same shape as /api/improve with a
    // new run `id`; 400 for missing prompt or feedback. Logged as an improve event with mode "revise".
    if (req.method === "POST" && apiPath === "/api/revise") {
      const body = await readBody(req, 22 * 1024 * 1024);
      if (typeof body.prompt !== "string" || !body.prompt.trim()) return send(res, 400, { error: "prompt must be a non-empty string." });
      if (typeof body.feedback !== "string" || !body.feedback.trim()) return send(res, 400, { error: "feedback must be a non-empty string." });
      const attachments = await processAttachments(body.attachments);
      const started = Date.now();
      const { provider, engine, target } = engineFor(attachments);
      const version = await instructions.active().catch((e) => { console.error("Could not read instructions:", e.message); return null; });
      const feedback = body.feedback.trim().slice(0, 4000);
      const previousId = typeof body.id === "string" && body.id ? body.id : undefined;
      const result = await engine.revise(String(body.input ?? ""), body.prompt, feedback, {
        target,
        analysis: body.analysis && typeof body.analysis === "object" && !Array.isArray(body.analysis) ? body.analysis : undefined,
        answers: body.answers && typeof body.answers === "object" && !Array.isArray(body.answers)
          ? Object.fromEntries(Object.entries(body.answers).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
          : undefined,
        context: body.context || undefined,
        attachments,
        guidance: version?.guidance || undefined,
      });
      const id = randomUUID();
      // Fire-and-forget logs, as for improve runs. The previous run counts as regenerated.
      if (previousId) {
        events.append({ type: "regenerate", id: previousId, at: new Date().toISOString() })
          .catch((e) => console.error("Could not write event log:", e.message));
      }
      events
        .append({
          type: "improve", id, at: new Date().toISOString(), input: result.input, target: result.target, mode: "revise",
          provider: provider.name, taskType: result.analysis.taskType, questions: result.analysis.questions.length,
          answers: result.answers, prompt: result.prompt, before: result.before.score, after: result.after.score,
          ms: Date.now() - started, instructionVersion: version?.id ?? "v1", feedback,
          ...(previousId ? { revisedFrom: previousId } : {}),
        })
        .catch((e) => console.error("Could not write event log:", e.message));
      return send(res, 200, { ...result, id });
    }
    // POST /api/proofread and /api/agent/rephrase: one model call to fix spelling and grammar (and
    // rephrase when `rephrase` is true), plus an offline quality score. Returns the result with a run
    // `id` (web) or the agent envelope; agent callers get 400 `invalid_argument` for bad types.
    if (req.method === "POST" && apiPath === "/api/proofread") {
      const body = await readBody(req);
      if (body.attachments !== undefined) throw new AttachmentError("Rephrase accepts text only. Use Improve prompt for attachments.");
      if (agentRoute && (typeof body.text !== "string" || (body.rephrase !== undefined && typeof body.rephrase !== "boolean"))) {
        return send(res, 400, { status: "failed", error: { code: "invalid_argument", message: "text must be a string and rephrase must be a boolean." } });
      }
      const provider = createProvider();
      const started = Date.now();
      const rephrase = body.rephrase === true;
      // Keep the text exactly as typed (no trim) so original_text matches the textbox.
      const result = await rephraseText(provider, String(body.text ?? ""), { rephrase });
      const id = randomUUID();
      // Fire-and-forget log entry, as for improve runs.
      events
        .append({
          type: "proofread", id, at: new Date().toISOString(), input: result.original_text, corrected: result.corrected_text,
          rephrase, provider: provider.name, changes: result.changes.length,
          spellingErrors: result.metadata.spelling_errors.length, grammarIssues: result.metadata.grammar_issues.length,
          ms: Date.now() - started,
        })
        .catch((e) => console.error("Could not write event log:", e.message));
      const response = { ...result, quality: scoreRephrase(result.original_text, result.corrected_text) };
      return send(res, 200, agentRoute
        ? { status: "completed", runId: id, result: response }
        : { ...response, id });
    }
    // POST /api/feedback: log a rating (1 or -1, optional note), a copy (original vs copied text)
    // or a regenerate for an improve run `id`. Returns `{ ok: true }`; 400 for a missing id or an
    // unknown type or rating value. The id is not checked against the log; unknown ids are ignored later.
    if (req.method === "POST" && apiPath === "/api/feedback") {
      const body = await readBody(req);
      const id = String(body.id ?? "");
      if (!id) return send(res, 400, { error: "Missing id" });
      const at = new Date().toISOString();
      let event: FeedbackEvent;
      // Notes and copied text are truncated so one request cannot bloat the log.
      if (body.type === "rating" && (body.value === 1 || body.value === -1)) {
        event = { type: "rating", id, at, value: body.value, ...(body.note ? { note: String(body.note).slice(0, 2000) } : {}) };
      } else if (body.type === "copy") {
        const original = String(body.original ?? "");
        // No `copied` text means the original was copied unchanged.
        const copied = String(body.copied ?? original);
        const edited = copied !== original;
        event = {
          type: "copy", id, at, edited, editRatio: Math.round(editRatio(original, copied) * 1000) / 1000,
          // The edited text is the best few-shot example and refinement signal. Stored locally only.
          ...(edited ? { copied: copied.slice(0, 20000) } : {}),
        };
      } else if (body.type === "regenerate") {
        event = { type: "regenerate", id, at };
      } else {
        return send(res, 400, { error: "Unknown feedback type" });
      }
      // Awaited (unlike run logs): the client should know if its feedback was not saved.
      await events.append(event);
      return send(res, 200, { ok: true });
    }
    // GET /api/stats: usage summary over the whole event log plus the log's file path.
    if (req.method === "GET" && apiPath === "/api/stats") {
      return send(res, 200, { file: events.file, ...summarize(await events.readAll()) });
    }
    // GET /api/metrics: per-day and per-instruction-version quality metrics. 500 if instructions.json is corrupt.
    if (req.method === "GET" && apiPath === "/api/metrics") {
      return send(res, 200, computeMetrics(await events.readAll(), await instructions.load()));
    }
    // Any other /api path is a 404, in the agent envelope for agent paths.
    if (apiPath.startsWith("/api/")) return send(res, 404, agentRoute
      ? { status: "failed", error: { code: "not_found", message: "Tool or endpoint not found." } }
      : { error: "Not found" });
    // Everything else: the built web app for GET, 405 for other methods.
    if (req.method === "GET") return serveStatic(req, res);
    send(res, 405, { error: "Method not allowed" });
  } catch (err: any) {
    // Body parse errors, provider/model failures and file errors. Uses `err.status` when an error
    // carries one, otherwise 500.
    const message = err?.message ?? String(err);
    send(res, err?.status ?? 500, agentRoute
      ? { status: "failed", error: { code: "request_failed", message } }
      : { error: message });
  }
});

// Binds to 127.0.0.1 by default so the API (and the provider credentials behind it) is not exposed
// on the network; set HOST to change that (Docker uses 0.0.0.0).
server.listen(PORT, HOST, () => {
  console.log(`Prompt improver API on http://${HOST}:${PORT}${envFile ? ` (config: ${envFile})` : " (no .env found)"}`);
});
