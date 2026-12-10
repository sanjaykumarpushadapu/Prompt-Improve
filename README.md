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

Production-style: `npm run build && npm start` serves the built React app and the API on http://127.0.0.1:8787.

## LLM configuration (.env)

| Variable | Meaning |
| --- | --- |
| `PROMPT_PROVIDER` | Engine that writes prompts: `anthropic`, `openai` or `ollama`. Empty = auto-pick by which key is set |
| `PROMPT_MODEL` | Optional model id override |
| `ANTHROPIC_API_KEY` | Claude API key |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | OpenAI or any OpenAI-compatible server (LM Studio, vLLM...) |
| `OLLAMA_HOST` | Local Ollama, default `http://localhost:11434` |
| `PORT`, `HOST` | API server address |

The engine model (who writes the prompt) and the target tool (where you paste it) are separate choices.
Copilot and Microsoft 365 Copilot are targets only, since they have no general-purpose API.

## How it works

```
your text ─► Analyze ─► Gap check (≤3 questions) ─► Compose ─► Critique & refine ─► Adapt to target ─► prompt
```

- `packages/core` – the engine: pipeline, rules (`src/rules`), target profiles (`src/targets`), providers, offline scorer
- `apps/server` – small Node API (`/api/analyze`, `/api/improve`, `/api/config`); keeps your API keys off the browser and serves the built web app
- `apps/web` – React + TypeScript (Vite) UI
- `evals/samples.json` – sample requests for checking prompt quality when rules change

Edit `packages/core/src/rules/*.ts` and `packages/core/src/targets/profiles.ts` to change how prompts are written.

## Development

```bash
npm test          # engine, scorer and provider tests (no API calls)
npm run typecheck
```

Requires Node 20.12 or newer.

## Roadmap

- Personal defaults learned from your answers, template import/export
