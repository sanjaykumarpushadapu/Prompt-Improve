# Prompt Improver

Type what you want in plain words. Get back a strong, structured prompt that follows prompt engineering
best practice, tuned for the AI tool you will paste it into: Claude, ChatGPT, Codex, Claude Code,
GitHub Copilot, Microsoft 365 Copilot, or a local model.

When your request is vague, it asks up to three short clarifying questions first (each has a default,
so you can skip). Then it writes the prompt, reviews it against a checklist, and shows a before/after score.
For work in an existing repository, the prompt tells the coding agent to find the relevant files,
configuration, and documentation. Clarifying questions are reserved for decisions that affect scope
or behavior and can't be inferred from the request or repository.

Every **Improve prompt** run first reshapes your text (fixes spelling and grammar and rephrases it for
clarity, one extra model call) and builds the prompt from the reshaped request; you can open
**Reshaped request used** under the result to see it. After a prompt is generated, type feedback such as
"make it shorter" or "ask for a table" under it and choose **Update prompt** (`POST /api/revise`) to get a
revised version. You can repeat this as often as you like.

## Quick start

```bash
npm install
# add your API key(s) to .env (if .env is missing: cp .env.example .env)
npm run dev              # API on :8787 + React app on http://localhost:5173
```

`PROMPT_PROVIDER` in `.env` also decides how the prompt is formatted (for example `ollama` gives a local-model prompt). Restart the app after changing it.
Type your rough text, answer any quick questions, and copy the result.
Use the sun/moon button in the header to switch between light and dark themes (it follows your system setting until you choose).

Production-style: `npm run build && npm start` serves the built React app and the API on http://127.0.0.1:8787.

### Attach screenshots and files

Use **Attach files**, drag files into the attachment area, or focus that area and paste a screenshot.
Add a short request describing what you want done, then choose **Improve prompt**. Remove individual
files with **Remove**. Changing attachments resets pending questions so the next analysis uses the new context.
Rephrase remains text-only; remove attachments to enable it.

- Images: PNG, JPEG and WebP. Anthropic, OpenAI-compatible and Ollama HTTP transports support images,
  but the selected model must support vision. Model/API errors are shown, not silently ignored.
  The Claude Code and GitHub Copilot CLI transports currently accept document text only.
- Documents: text-based PDF (up to 50 pages), DOCX and PowerPoint PPTX (slide text and speaker notes,
  up to 300 slides). Old binary .ppt files must be saved as .pptx first. The server extracts text, not formatting,
  embedded pictures or scanned-page OCR. For scanned content, attach screenshots with a vision model or supply OCR text.
- UTF-8 text/code: TXT, MD, CSV, JSON, XML, HTML, CSS, JS/JSX, TS/TSX, PY, JAVA, CS, C/CPP/H,
  GO, RS, SQL, YAML/YML and LOG. HTML/XML is treated as text, never rendered.
- Limits: 5 files, 5 MB per file, 15 MB total, and 60,000 extracted text characters across all files.
  DOCX and PPTX archives are also limited to 1,000 entries and 20 MB expanded contents. Oversized, empty,
  corrupt, encrypted or unsupported files produce errors rather than silently truncated context.

Files are processed in memory and sent to the configured model provider for analysis, composition
and review. Text is labeled as untrusted evidence; images use the provider's native vision input
(base64 is transport encoding, not text for the model to interpret). The final prompt includes relevant
facts and can tell you to reattach original files in the destination tool; copying a prompt does not copy its attachments.

Original files and attachment payloads are not saved to localStorage or the event log. Generated
prompts, clarifying answers and analysis can contain facts from the files; prompts and answers follow
the app's existing history/feedback retention. Provider-side retention policies still apply. Do not upload secrets.
Reloading or loading a recent request requires reattaching its files.

`POST /api/analyze`, `/api/improve` and `/api/agent/improve` accept optional
`attachments: [{ "name": "spec.txt", "mediaType": "text/plain", "data": "<base64 bytes>" }]`.
Resend the same attachments when answering questions. Existing text-only request and response shapes remain valid.
`GET /api/config` adds an `attachments` object with byte/count limits, extensions, and the transport's
`supportsImages` flag (not a guarantee that the selected model supports vision).

### Docker

Docker runs the production build (Docker Desktop with Compose v2):

```bash
docker compose up -d --build --force-recreate  # production app on http://localhost:8788
```

Always use this full command after code changes. `--build` builds a new image from the current code, and
`--force-recreate` replaces the running container, so the browser never shows an old build. Data in the
`app-data` volume is kept. Hard-refresh the browser (Ctrl+F5) afterwards.

Docker reads the same `.env` as `npm run dev` (provider, model, keys). Without a `.env` it uses Ollama with `qwen3:8b`.
For Ollama it always connects to the Ollama on your machine through `host.docker.internal:11434`; set `PROMPT_MODEL` to use another model already installed there.

Ollama requests disable extra model thinking (`think: false`) to reduce waiting time with models such
as Qwen3. Clarifying questions and the review pass still run as before.
Actual speed depends on your model and hardware; rebuild and restart the app (or rebuild the Docker
image) after updating to apply this change.

In containers, use `anthropic`, `openai` or `ollama` as `PROMPT_PROVIDER`. The `claude-code` and `github-copilot` engines need their signed-in CLIs, which are not installed in the image.

## LLM configuration (.env)

Most setups need only the first two or three settings; the rest are optional and listed commented out in `.env.example`.

| Variable | Meaning |
| --- | --- |
| `PROMPT_PROVIDER` | Engine that writes prompts: `claude-code`, `github-copilot`, `anthropic`, `openai` or `ollama`. Empty = auto-pick by which key is set (anthropic, then openai, then ollama). Also sets the prompt format: `ollama` → local model, `anthropic` → Claude, `openai` → ChatGPT, `claude-code` → Claude Code, `github-copilot` → GitHub Copilot |
| `PROMPT_MODEL` | Model id. Empty = default: `qwen3:8b` (ollama), `claude-sonnet-5-5` (anthropic), `gpt-5` (openai), the CLI's default (claude-code, github-copilot) |
| `PROMPT_REASONING_EFFORT` | `github-copilot` only: `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Lower is faster. Needs `PROMPT_MODEL` set, because the CLI rejects it with its `auto` model. Empty = the model's default. The analyze step always uses `low` |
| `ANTHROPIC_API_KEY` | Claude API key |
| `OPENAI_API_KEY` | OpenAI API key |
| `OLLAMA_HOST` | Ollama address, default `http://localhost:11434` (Docker always uses `http://host.docker.internal:11434`) |
| `OPENAI_BASE_URL` | Any OpenAI-compatible server (LM Studio, vLLM...), default `https://api.openai.com/v1` |
| `CLAUDE_CODE_PATH` | Path to the `claude` command, only if it is not on your PATH |
| `CLAUDE_CODE_OAUTH_TOKEN` | Optional long-lived claude-code login from `claude setup-token` |
| `COPILOT_CLI_PATH` | Optional path to the native `copilot` executable (`copilot.exe` on Windows) to override PATH lookup |
| `PORT`, `HOST` | API server address, default `127.0.0.1:8787` (Docker always uses `0.0.0.0:8787`, opened at http://localhost:8788) |
| `EVENTS_FILE` | Where the feedback log is written (default `data/events.jsonl`) |
| `INSTRUCTIONS_FILE` | Learned instruction versions (default `data/instructions.json`) |
| `RUBRIC_SCORING` | `on` (default) grades every prompt in the background with one extra model call; `off` disables it |

### Use your Claude Pro/Max plan (no API key)

Set `PROMPT_PROVIDER=claude-code`. The server then runs the Claude Code CLI (`claude -p`) on your machine,
which uses the Claude plan you are signed in with. Usage counts against your plan's normal limits.

1. Install Claude Code: `npm install -g @anthropic-ai/claude-code` (or see https://claude.com/claude-code)
2. Run `claude` once in a terminal and sign in with your Claude account
3. `npm run dev`

Each prompt makes 2–3 calls, so expect roughly 10–30 seconds per prompt.

### Use your GitHub Copilot plan (no API key)

1. Install the latest [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli). On Windows, use `winget install GitHub.Copilot`.
2. Run `copilot login` and sign in with a GitHub account that has Copilot CLI access. VS Code sign-in does not replace this CLI setup.
3. Set `PROMPT_PROVIDER=github-copilot` in `.env`, leave `PROMPT_MODEL` empty to use Copilot CLI's default, and start or restart the app with `npm run dev`.

On Windows, if PATH only provides an npm command shim (`copilot.cmd` or `copilot.ps1`) or a VS Code
launcher that cannot find the CLI, set `COPILOT_CLI_PATH` to the standalone `copilot.exe`.
Prompt Improver uses the CLI's local sign-in and sends prompts to GitHub Copilot. Calls count against your plan's usage limits.
The CLI can also keep local session history.

The engine model (who writes the prompt) and the target tool (where you paste it) are separate choices.
You can use GitHub Copilot as either. Microsoft 365 Copilot is a target only.

Each Copilot CLI call has about 5–6 seconds of startup overhead. For faster prompts, set `PROMPT_MODEL` (for example
`gpt-6-luna`) and `PROMPT_REASONING_EFFORT=low`; on a sample request this cut a run from about 38 to 29 seconds.

## How it works

```
your text ─► Analyze ─► Gap check (≤3 questions) ─► Compose ─► Critique & refine ─► Adapt to target ─► prompt
```

The critique is a separate model call on purpose. Merging it into compose was about 25% faster, but on the eval
cases the composed prompts invented more details (faithfulness 3.6 → 2.9 out of 5), so it stays a second pass.

- `packages/core` – the engine: pipeline, rules (`src/rules`), target profiles (`src/targets`), providers, offline scorer
- `apps/server` – small Node API (`/api/agent`, `/api/analyze`, `/api/improve`, `/api/revise`, `/api/proofread`, `/api/config`); keeps your API keys off the browser and serves the built web app
- `apps/web` – React + TypeScript (Vite) UI styled with Tailwind CSS v4; shared UI pieces in `src/components/ui.tsx`, theme in `src/theme/`; recent prompts and usage stats are in a keyboard-accessible disclosure aligned to the right edge of the app
- `evals/cases.json` + `scripts/eval.mjs` – regression cases and the LLM-judge eval runner

### Use Prompt Improver as an agent

The same prompt engine can run through the web app, be embedded as the `@prompt-improver/core` library, or be called by another agent over HTTP with JSON. The HTTP tool contract is discoverable at `GET /api/agent`; it describes the available tools, input schemas and response envelope. It is a small REST tool interface, not an MCP server; an MCP-capable host can expose these endpoints through its own adapter.

Available tools:

- `POST /api/agent/improve` – create a target-specific prompt. The `target` is independent of the model provider.
- `POST /api/agent/rephrase` – correct or rephrase text.
- `POST /api/agent/score` – score prompt quality offline.

Tool responses use `status: "completed"`, `"needs_input"` or `"failed"`. To let the agent ask for clarification, call improve with `clarify: "ask"`. If it returns `needs_input`, collect answers and send a second request with the returned `analysis` and an `answers` object keyed by question ID. Use `clarify: "use_defaults"` to proceed immediately with defaults (the default behaviour), or `"never"` to skip questions.

```json
{
  "input": "Review this API design and identify the biggest risks",
  "target": "codex",
  "clarify": "use_defaults"
}
```

By default the API binds to `127.0.0.1`, so it is available only on the local machine. Set `HOST` to allow a trusted agent on another machine to connect; this API does not provide authentication, so do not expose it to an untrusted network. No provider credentials are included in tool requests or responses.

Edit `packages/core/src/rules/*.ts` and `packages/core/src/targets/profiles.ts` to change how prompts are written.

### Correct and rephrase text

Click **Rephrase** instead of **Improve prompt** to check the same text for spelling and grammar, fix any issues, and then rephrase it for clarity. The final version uses a professional, developer-documentation tone and preserves the original meaning and technical terminology.

The result shows the original and corrected text side by side (removed words struck through in red, added words in green) and a list of each change with its type. **Copy JSON** copies the result in this shape:

```json
{
  "original_text": "...",
  "corrected_text": "...",
  "changes": [{ "original": "teh", "corrected": "the", "type": "spelling", "reason": "Typo" }],
  "metadata": { "spelling_errors": ["teh -> the"], "grammar_issues": [] }
}
```

Each rephrase is one model call (`POST /api/proofread` with `{ "text": "...", "rephrase": true }`, up to 20,000 characters) and is logged to `data/events.jsonl`. Rephrase runs do not count in the prompt stats or the self-improvement loop.

The **Rephrase quality** pill shows an offline 0–100 score that needs no extra model call. It is also returned as `quality` in the API response, but it is not included in the copied JSON. It weights three metrics:

| Metric | Weight | How it is measured |
| --- | --- | --- |
| Semantic similarity | 40% | Cosine similarity of the word-frequency vectors of the original and the rephrased text. It compares the words used, not meaning through embeddings. |
| Technical fidelity | 40% | Exact-match ratio of protected terms in the original (code, URLs, paths, identifiers, numbers, versions, CLI flags, acronyms). Terms that were changed or dropped are listed. |
| Clarity | 20% | Flesch Reading Ease mapped to a 1–5 scale (60 or more = 5), shown before and after. |

## Feedback and measuring quality

- Rate each prompt with the thumbs up/down buttons, and edit it before copying if needed. The app logs runs, ratings, copies (and how much you edited) and regenerations to `data/events.jsonl` on your machine. Recent prompts and usage stats are available at the right edge of the app.
- `npm run eval` runs the cases in `evals/cases.json` through the engine and has an LLM judge score each result (intent, completeness, target fit, faithfulness, usability → 0–100). Results are saved in `evals/results/` and compared with the previous run. Use `--limit 5` for a quick check. Each case makes 3–4 model calls. Cases can set `maxClarifyingQuestions` to fail when the engine asks too many questions. The 5 `fresh-*` cases ask for "latest" or "current" things the model may not know, and check that the prompt uses placeholders instead of invented versions.

## Self-improvement loop

The app learns from your history without training any model. Everything stays in `data/` on your machine, and your prompts only go to the model provider you already use.

- **Every request is stored**: the input, the improved prompt, the instruction version used, a background rubric score (clarity, context, constraints, output format, faithfulness, each 1–5), and your feedback (thumbs, copy as is, or your edited text).
- **Few-shot examples**: each new prompt is written with up to 3 of your best past runs as examples. Your own edits count most, then 👍, then copied as is, then a high rubric score. 👎 runs are never used. Examples are picked for the same tool and task type first, then for variety, within about 1,500 tokens.
- **Instruction refinement**: `npm run refine` reads the recent 👎, low-scored and edited runs, asks the model for a revised set of extra rules (a new instruction version), then writes prompts for held-out past requests with both versions and grades them. The new version is promoted only if its mean score is at least 0.1 higher and it wins more often than it loses. About 1 in 5 runs is held out and never used for examples or refinement. With fewer than 8 held-out requests it reports that and does not promote. Add `--with-eval-cases` to top up with `evals/cases.json`.
- **Rollback**: `npm run versions` lists every version with its scores and why it was promoted or rejected. `npm run versions -- rollback` makes the previous version active again, and `npm run versions -- rollback v2` picks one.
- **Metrics**: `npm run metrics` prints the average rubric score and 👍 rate per day and per version. The same data is at `GET /api/metrics`.

Run the refinement job daily, for example with cron (`crontab -e`):

```
0 9 * * * cd ~/Projects/Prompt-Improve && npm run refine >> data/refine.log 2>&1
```

Cost: background scoring is one extra call per prompt. A refine run is about 1 call plus 5 per held-out request (up to 12 by default), so roughly 60 calls.

## Development

```bash
npm test          # engine, scorer and provider tests (no API calls)
npm run typecheck
```

Requires Node 20.12 or newer.

GitHub Actions runs tests and type-checking on Node 22 for pull requests and pushes to `main`.
Pull requests also run the npm production build.

When a merge or other push updates `main`, a separate workflow builds the same `prod` Docker target
used by Compose. Look for **Docker build #N** in the **Actions** tab for the build number and result.
Pull request checks do not use Docker build numbers. The Docker workflow does not start an app
container, publish an image, deploy, or need a `.env` file.

## Roadmap

- Personal defaults learned from your answers, template import/export
