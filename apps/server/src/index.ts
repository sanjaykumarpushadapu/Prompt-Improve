import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PromptEngine,
  TARGETS,
  TARGET_IDS,
  createProvider,
  isTargetId,
  loadEnv,
  scorePrompt,
  type Analysis,
  type Mode,
  type ProviderName,
} from "@prompt-improver/core";

const envFile = loadEnv();
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";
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

function engineFor(body: { provider?: string; model?: string }) {
  const provider = createProvider({ provider: (body.provider || undefined) as ProviderName | undefined, model: body.model || undefined });
  return { provider, engine: new PromptEngine(provider) };
}

function checkTarget(t: unknown) {
  const target = typeof t === "string" && t ? t : "generic";
  if (!isTargetId(target)) throw Object.assign(new Error(`Unknown target "${target}"`), { status: 400 });
  return target;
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
      try {
        provider = createProvider().name;
      } catch (e: any) {
        setupError = `${e.message}. Add it to your .env file and restart.`;
      }
      return send(res, 200, {
        provider,
        setupError,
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
      const { engine } = engineFor(body);
      const analysis = await engine.analyze(String(body.input ?? ""), mode === "quick" ? 0 : 3, body.context || undefined);
      return send(res, 200, { analysis });
    }
    if (req.method === "POST" && path === "/api/improve") {
      const body = await readBody(req);
      const { engine } = engineFor(body);
      const result = await engine.improve(String(body.input ?? ""), {
        target: checkTarget(body.target),
        mode: (body.mode ?? "guided") as Mode,
        context: body.context || undefined,
        analysis: body.analysis as Analysis | undefined,
        answers: body.answers ?? undefined,
      });
      return send(res, 200, result);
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
