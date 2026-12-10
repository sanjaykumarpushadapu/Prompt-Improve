# Prompt Improver

Type what you want in plain words. Get back a strong, structured prompt that follows prompt engineering
best practice, tuned for the AI tool you will paste it into: Claude, ChatGPT, Codex, Claude Code,
GitHub Copilot, Microsoft 365 Copilot, or a local model.

When your request is vague, it asks up to three short clarifying questions first (each has a default,
so you can skip). Then it writes the prompt, reviews it against a checklist, and shows a before/after score.

## Quick start

```bash
npm install
# add your API key(s) to .env (if .env is missing: cp .env.example .env)
npm run dev              # API on :8787 + React app on http://localhost:5173
```

Type your rough text, pick where you will use the prompt, answer any quick questions, and copy the result.
Use the sun/moon button in the header to switch between light and dark themes (it follows your system setting until you choose).

Production-style: `npm run build && npm start` serves the built React app and the API on http://127.0.0.1:8787.

## LLM configuration (.env)

| Variable | Meaning |
| --- | --- |
| `PROMPT_PROVIDER` | Engine that writes prompts: `claude-code`, `anthropic`, `openai` or `ollama`. Empty = auto-pick by which key is set |
| `CLAUDE_CODE_PATH` | Path to the `claude` command, only if it is not on your PATH |
| `PROMPT_MODEL` | Optional model id override |
| `ANTHROPIC_API_KEY` | Claude API key |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | OpenAI or any OpenAI-compatible server (LM Studio, vLLM...) |
| `OLLAMA_HOST` | Local Ollama, default `http://localhost:11434` |
| `PORT`, `HOST` | API server address |
| `EVENTS_FILE` | Where the feedback log is written (default `data/events.jsonl`) |

### Use your Claude Pro/Max plan (no API key)

Set `PROMPT_PROVIDER=claude-code`. The server then runs the Claude Code CLI (`claude -p`) on your machine,
which uses the Claude plan you are signed in with. Usage counts against your plan's normal limits.

1. Install Claude Code: `npm install -g @anthropic-ai/claude-code` (or see https://claude.com/claude-code)
2. Run `claude` once in a terminal and sign in with your Claude account
3. `npm run dev`

Each prompt makes 2–3 calls, so expect roughly 10–30 seconds per prompt.

The engine model (who writes the prompt) and the target tool (where you paste it) are separate choices.
Copilot and Microsoft 365 Copilot are targets only, since they have no general-purpose API.

## How it works

```
your text ─► Analyze ─► Gap check (≤3 questions) ─► [Research] ─► Compose ─► Critique & refine ─► Adapt to target ─► prompt
```

- `packages/core` – the engine: pipeline, rules (`src/rules`), target profiles (`src/targets`), providers, offline scorer
- `apps/server` – small Node API (`/api/analyze`, `/api/improve`, `/api/config`); keeps your API keys off the browser and serves the built web app
- `apps/web` – React + TypeScript (Vite) UI styled with Tailwind CSS v4; shared UI pieces in `src/components/ui.tsx`, theme in `src/theme/`
- `evals/cases.json` + `scripts/eval.mjs` – regression cases and the LLM-judge eval runner

### Research step (optional)

Tick **Look things up first (slower)** to run a short research loop before the prompt is written. The model thinks, calls a tool, reads the result, and repeats (at most 4 tool calls), then the facts it found are added to the prompt. The result card shows **What I looked up**. Tools live in `packages/core/src/agent/tools.ts`: a `calculator` and a `web_search` placeholder. Web search is not connected yet, so for now the step mostly helps with exact numbers; pass a `search` function to `defaultTools()` to connect a search API. Research adds 1–5 model calls.

Edit `packages/core/src/rules/*.ts` and `packages/core/src/targets/profiles.ts` to change how prompts are written.

## Feedback and measuring quality

- Rate each prompt with the thumbs up/down buttons, and edit it before copying if needed. The app logs runs, ratings, copies (and how much you edited) and regenerations to `data/events.jsonl` on your machine. The sidebar shows your usage stats.
- `npm run eval` runs the 32 cases in `evals/cases.json` through the engine and has an LLM judge score each result (intent, completeness, target fit, faithfulness, usability → 0–100). Results are saved in `evals/results/` and compared with the previous run. Use `--limit 5` for a quick check. Each case makes 3–4 model calls. Add `--research` to run the cases with the research step, so you can compare scores with and without it.

## Development

```bash
npm test          # engine, scorer and provider tests (no API calls)
npm run typecheck
```

Requires Node 20.12 or newer.

## Roadmap

- Personal defaults learned from your answers, template import/export
