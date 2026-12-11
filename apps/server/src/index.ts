import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
  type FeedbackEvent,
  type Analysis,
  type Mode,
  type TargetId,
} from "@prompt-improver/core";

const envFile = loadEnv();
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";
// Feedback log (JSON Lines). Lives next to .env by default: <project>/data/events.jsonl
const events = new EventStore(process.env.EVENTS_FILE || join(envFile ? dirname(envFile) : process.cwd(), "data", "events.jsonl"));
// Instruction versions learned by the refinement job (npm run refine). Lives next to the event log.
const instructions = new InstructionStore(process.env.INSTRUCTIONS_FILE || join(dirname(events.file), "instructions.json"));
// Rubric-score every improved prompt in the background (one extra model call). RUBRIC_SCORING=off disables it.
const RUBRIC_SCORING = (process.env.RUBRIC_SCORING ?? "on").toLowerCase() !== "off";
const WEB_DIST = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../web/dist");

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<any> {
  let data = "";
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 2_000_000) throw new Error("Request too large");
  }
  return data ? JSON.parse(data) : {};
}

// The prompt is formatted for the same tool family that PROMPT_PROVIDER uses, so one setting drives both.
const PROVIDER_TARGETS: Record<string, TargetId> = {
  ollama: "local",
  anthropic: "claude",
  openai: "chatgpt",
  "claude-code": "claude-code",
  "github-copilot": "github-copilot",
};

/** Creates the configured provider and engine, and resolves the target format from the provider. */
function engineFor() {
  const provider = createProvider();
  const target = PROVIDER_TARGETS[provider.name] ?? "generic";
  return { provider, engine: new PromptEngine(provider), target };
}

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

async function serveStatic(req: IncomingMessage, res: ServerResponse) {
  const urlPath = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  const file = normalize(join(WEB_DIST, urlPath === "/" ? "index.html" : urlPath));
  if (!file.startsWith(WEB_DIST)) return send(res, 403, { error: "Forbidden" });
  try {
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    try {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(await readFile(join(WEB_DIST, "index.html")));
    } catch {
      send(res, 404, { error: "Web app not built. Run `npm run build` or use `npm run dev`." });
    }
  }
}

const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (req.method === "GET" && path === "/api/config") {
      let provider = process.env.PROMPT_PROVIDER || "ollama";
      let setupError: string | null = null;
      let healthy = false;
      try {
        const configuredProvider = createProvider();
        provider = configuredProvider.name;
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
        setupError = `${e.message}. Add it to your .env file and restart.`;
      }
      return send(res, 200, {
        provider,
        setupError,
        healthy,
        model: process.env.PROMPT_MODEL || null,
        keys: { anthropic: Boolean(process.env.ANTHROPIC_API_KEY), openai: Boolean(process.env.OPENAI_API_KEY) },
        targets: TARGET_IDS.map((id) => ({ id, label: TARGETS[id].label })),
      });
    }
    if (req.method === "POST" && path === "/api/score") {
      const body = await readBody(req);
      return send(res, 200, scorePrompt(String(body.text ?? "")));
    }
    if (req.method === "POST" && path === "/api/analyze") {
      const body = await readBody(req);
      const mode = (body.mode ?? "guided") as Mode;
      const { engine } = engineFor();
      const analysis = await engine.analyze(String(body.input ?? ""), mode === "quick" ? 0 : 3, body.context || undefined);
      return send(res, 200, { analysis });
    }
    if (req.method === "POST" && path === "/api/improve") {
      const body = await readBody(req);
      const { provider, engine, target } = engineFor();
      const started = Date.now();
      const mode = (body.mode ?? "guided") as Mode;
      // Learned state: the active instruction version and few-shot examples from past runs.
      // A broken history or instruction file must never block improving a prompt.
      const version = await instructions.active().catch((e) => { console.error("Could not read instructions:", e.message); return null; });
      const history = await events.readAll().then(buildHistory).catch(() => []);
      const input = String(body.input ?? "");
      const result = await engine.improve(input, {
        target,
        mode,
        context: body.context || undefined,
        analysis: body.analysis as Analysis | undefined,
        answers: body.answers ?? undefined,
        selfCheck: body.selfCheck === true,
        guidance: version?.guidance || undefined,
        examples: (a) => selectExamples(history, { target, taskType: a.taskType, input }),
      });
      const id = randomUUID();
      // Logging must never break the main flow.
      events
        .append({
          type: "improve", id, at: new Date().toISOString(), input: result.input, target: result.target, mode,
          provider: provider.name, taskType: result.analysis.taskType, questions: result.analysis.questions.length,
          answers: result.answers, prompt: result.prompt, before: result.before.score, after: result.after.score,
          ms: Date.now() - started,
          instructionVersion: version?.id ?? "v1",
          ...(result.examples?.length ? { exampleIds: result.examples.map((e) => e.id) } : {}),
          ...(result.selfCheck
            ? { selfCheckSteps: result.selfCheck.trace.length, selfCheckRevisions: result.selfCheck.rolledBack ? 0 : result.selfCheck.revisions }
            : {}),
        })
        .catch((e) => console.error("Could not write event log:", e.message));
      if (RUBRIC_SCORING) {
        // After the response: grade the prompt with the same model provider. Only the score is logged.
        scoreWithRubric(provider, { input: result.input, target: result.target, prompt: result.prompt })
          .then((s) => events.append({ type: "score", id, at: new Date().toISOString(), scores: s.scores, mean: s.mean, total: s.total, comment: s.comment, judge: provider.name }))
          .catch((e) => console.error("Rubric scoring failed:", e.message));
      }
      const { examples: _examples, ...publicResult } = result;
      return send(res, 200, { ...publicResult, id });
    }
    if (req.method === "POST" && path === "/api/proofread") {
      const body = await readBody(req);
      const provider = createProvider();
      const started = Date.now();
      const rephrase = body.rephrase === true;
      // Keep the text exactly as typed (no trim) so original_text matches the textbox.
      const result = await rephraseText(provider, String(body.text ?? ""), { rephrase });
      const id = randomUUID();
      events
        .append({
          type: "proofread", id, at: new Date().toISOString(), input: result.original_text, corrected: result.corrected_text,
          rephrase, provider: provider.name, changes: result.changes.length,
          spellingErrors: result.metadata.spelling_errors.length, grammarIssues: result.metadata.grammar_issues.length,
          ms: Date.now() - started,
        })
        .catch((e) => console.error("Could not write event log:", e.message));
      return send(res, 200, { ...result, id, quality: scoreRephrase(result.original_text, result.corrected_text) });
    }
    if (req.method === "POST" && path === "/api/feedback") {
      const body = await readBody(req);
      const id = String(body.id ?? "");
      if (!id) return send(res, 400, { error: "Missing id" });
      const at = new Date().toISOString();
      let event: FeedbackEvent;
      if (body.type === "rating" && (body.value === 1 || body.value === -1)) {
        event = { type: "rating", id, at, value: body.value, ...(body.note ? { note: String(body.note).slice(0, 2000) } : {}) };
      } else if (body.type === "copy") {
        const original = String(body.original ?? "");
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
      await events.append(event);
      return send(res, 200, { ok: true });
    }
    if (req.method === "GET" && path === "/api/stats") {
      return send(res, 200, { file: events.file, ...summarize(await events.readAll()) });
    }
    if (req.method === "GET" && path === "/api/metrics") {
      return send(res, 200, computeMetrics(await events.readAll(), await instructions.load()));
    }
    if (path.startsWith("/api/")) return send(res, 404, { error: "Not found" });
    if (req.method === "GET") return serveStatic(req, res);
    send(res, 405, { error: "Method not allowed" });
  } catch (err: any) {
    send(res, err?.status ?? 500, { error: err?.message ?? String(err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Prompt improver API on http://${HOST}:${PORT}${envFile ? ` (config: ${envFile})` : " (no .env found)"}`);
});
