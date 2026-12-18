# AGENTS.md

Canonical instructions for AI coding agents working in this repo (Claude Code, Codex, Cursor, GitHub Copilot).
Tool-specific files (`CLAUDE.md`, `.github/copilot-instructions.md`, `.cursor/rules/project.mdc`) point here.

## Project overview

Prompt Improver is a local web app: the user types a rough request in plain words and gets back a
structured, best-practice prompt to paste into another AI tool (Claude, ChatGPT, Codex, Claude Code,
GitHub Copilot, Microsoft 365 Copilot, local models). If the request is vague, it asks up to 3
clarifying questions first, each with a default answer.

- Web app only, **desktop only**. Do not add mobile breakpoints, responsive rules or a hamburger menu.
- The CLI was removed on purpose. Do not re-add it unless asked.
- TypeScript everywhere, ESM (`"type": "module"`), npm workspaces. Node `>=20` per `package.json`
  (`process.loadEnvFile` in `packages/core/src/utils/env.ts` needs Node 20.12+).

## Repository structure

- `packages/core/` – the engine, no UI. Built with `tsc` to `dist/`; the server imports `@prompt-improver/core` from there.
  - `src/engine.ts` – pipeline: analyze → clarify → compose → critique → adapt (`PromptEngine.improve`); `PromptEngine.revise` rewrites a generated prompt from the person's feedback (one call + adapt).
  - The core package can be embedded directly; `GET /api/agent` lets other agents discover the server's HTTP tools.
  - `src/prompts.ts` – system prompts for each model call.
  - `src/rules/principles.ts`, `src/rules/templates.ts` – prompt-engineering rules and per-task templates (plain data).
  - `src/targets/profiles.ts` – how the final prompt is shaped per target tool.
  - `src/providers/` – engine backends: `anthropic`, `claude-code` (spawns `claude -p`), `github-copilot` (uses the signed-in Copilot CLI), `openai`, `ollama`; `index.ts` has `createProvider`.
  - `src/score.ts` – offline heuristic 0–100 prompt score (no model calls).
  - `src/rephrase/rephrase.ts` – `rephraseText` (spelling/grammar check with optional rephrasing, one model call) returning `original_text`, `corrected_text`, `changes`, `metadata`.
  - `src/rephrase/score.ts` – `scoreRephrase`: offline rephrase quality (40% word cosine similarity, 40% exact match of technical terms, 20% Flesch-based clarity on a 1–5 scale), returned as `quality` by `/api/proofread`.
  - `src/events.ts` – JSON Lines event log (`EventStore`), `summarize` usage stats, `editRatio`.
  - `src/learn/eval.ts` – LLM-judge rubric (`RUBRIC`, `judgePrompt`), `runEval`, `summarizeEval`.
  - `src/learn/` – self-improvement: `history.ts` (joins events into records, held-out split), `rubric.ts` (1–5 grader), `fewshot.ts` (example selection), `instructions.ts` (`InstructionStore`, versions, rollback), `refine.ts` (`runRefinement`), `metrics.ts`.
  - `src/utils/env.ts` – loads the nearest `.env` upward from the cwd.
  - `test/` – `node:test` tests; `helpers.ts` has `ScriptedProvider` (fake model).
- `apps/server/` – `node:http` API (`GET /api/config`, `GET /api/agent`, `GET /api/stats`, `POST /api/score`, `/api/analyze`, `/api/improve`, `/api/revise`, `/api/proofread`, `/api/feedback`, plus agent tool routes under `/api/agent/`); also serves `apps/web/dist` in production. Keeps API keys out of the browser. Improve and rephrase runs get an `id` and are logged; feedback (rating, copy, regenerate) refers to an improve run's `id`.
  - `src/attachments.ts` validates in-memory uploads and extracts PDF/DOCX/PPTX (slide text + speaker notes)/UTF-8 text. Limits: 5 files, 5 MB each, 15 MB total, 60,000 extracted characters. No original files/payloads in logs.
  - Analyze/improve accept optional base64 `attachments`; `/api/config` exposes limits and image transport support. Native images require a vision model through an HTTP provider; CLI providers reject images. Rephrase is text-only.
- `apps/web/` – React 19 + Vite + Tailwind CSS v4 UI.
  - `src/App.tsx` – the single page (header, editor and result column, recent-prompt disclosure at the right edge of the app). Every Improve run first reshapes the typed request through `/api/proofread` (rephrase on; a failed reshape falls back to the typed text), then analyzes/composes the reshaped text. Under the result, a feedback box calls `/api/revise` and can be repeated.
  - `src/components/ui.tsx` – shared `Button`, `Card`, `Field`, `TextArea`, `TextInput`, `Select`, `Alert`, `Spinner`, `ScoreBadge`.
  - `src/components/RephraseCard.tsx`, `src/lib/diff.ts` – rephrase result (side-by-side word diff, change list, copy JSON).
  - `src/components/AttachmentInput.tsx` – file selector, drop/paste area, transient file list and client validation.
  - `src/components/ThemeToggle.tsx`, `src/theme/ThemeProvider.tsx` – dark/light theme (class `dark` on `<html>`, saved in `localStorage` key `pi.theme`).
  - `src/styles.css` – Tailwind import, `@custom-variant dark`, design tokens in `@theme` (`accent-*` colours, `rounded-card`, `shadow-card`).
  - `src/api.ts` – fetch client; its types mirror core types by hand (no Node imports in the browser bundle).
  - `index.html` – inline script applies the theme before first paint.
- `scripts/dev.mjs` – runs server and web dev servers together.
- `Dockerfile`, `compose.yaml`, `.dockerignore` – Docker setup runs the `prod` target through Compose on host :8788, mapping to the app server on container :8787. `npm run dev` remains local on Vite :5173 and API :8787.
- `scripts/eval.mjs` – runs `evals/cases.json` through the engine and an LLM judge; writes `evals/results/<timestamp>.json` (git-ignored) and compares with the previous run.
- `evals/cases.json` – regression cases (`id`, `input`, `target`, optional `expect` and `maxClarifyingQuestions`).
- `data/events.jsonl` – local feedback log (git-ignored; override with `EVENTS_FILE`). Contains the user's prompts: never commit or print it.
- `data/instructions.json` – learned instruction versions (git-ignored; `INSTRUCTIONS_FILE`). Written by `npm run refine`; never edit the active version by hand, promote only through the held-out check.
- `.env.example` – documented LLM settings. `.env` is git-ignored and holds secrets.

## Commands (run from the repo root)

| Task | Command | Notes |
| --- | --- | --- |
| Install | `npm install` | |
| Dev | `npm run dev` | Builds core, then API on :8787 + Vite on http://localhost:5173 (proxies `/api`) |
| Build all | `npm run build` | core → server + web |
| Production | `npm start` | Serves API and built web app on http://127.0.0.1:8787 |
| Docker production | `docker compose up -d --build --force-recreate` | Always use this full command: builds a new image from the current code and replaces the running container (keeps the `app-data` volume). Reads `.env` (default: host Ollama with `qwen3:8b`) and serves the production build on http://localhost:8788 |
| Tests | `npm test` | Core and server tests; fake providers only, no model network calls or API keys needed |
| One test file | `cd packages/core && node --import tsx --test test/engine.test.ts` | |
| Type check | `npm run typecheck` | core, server and web |
| Refine | `npm run refine` | Daily job; calls the model (~60 calls). Flags: `--with-eval-cases`, `--min-heldout 8`, `--margin 0.1`, `--judge <provider>` |
| Metrics | `npm run metrics` | Per day and per instruction version; also `GET /api/metrics` |
| Versions | `npm run versions` / `npm run versions -- rollback [id]` | List or roll back instruction versions |
| Eval | `npm run eval -- --limit 5` | Calls the configured model (uses plan limits or API credit). Flags: `--only id1,id2`, `--concurrency 2`, `--judge <provider>`, `--label name` |

- After changing `packages/core/src`, rebuild core (`npm run build -w @prompt-improver/core`) before the server sees it. `npm run dev` does this once at start.
- TODO: no linter or formatter is configured (no ESLint/Prettier config found). Ask before adding one.
- `.github/workflows/ci.yml` runs tests and type-checking on pull requests and pushes to `main`, and the npm build on pull requests.
- `.github/workflows/docker-build.yml` builds the Docker `prod` target on pushes to `main` only, with run names `Docker build #N`.
- TODO: there are no unit tests for `apps/web`; verify UI behavior in the browser. Server tests cover attachment processing and routes.

## Code style and conventions

Follow what the existing code does:
- Strict TypeScript (`tsconfig.base.json`), ES2022, `NodeNext` modules: relative imports in core and server end in `.js`.
- 2-space indent, double quotes, semicolons, trailing commas.
- No new runtime dependencies in core or server. Providers call HTTP APIs with plain `fetch`; don't add SDKs.
- Web: style with Tailwind utility classes. Reuse the components in `ui.tsx` instead of repeating long class strings.
  Every colour needs a `dark:` variant. Use the `accent-*` tokens for the accent colour, never hard-coded hex values.
- Typography defaults live in `styles.css` under `:root` as `--app-font-*` variables, inherited by both themes.
  Override these in `.dark` only if a theme needs different typography. Font-family utilities use `@theme inline`
  so scoped overrides resolve on the component. A nested font scope must also apply `font-sans` or `font-mono`;
  changing a variable alone does not replace an inherited computed `font-family`. Set scoped size, weight and style
  with `text-[length:var(--app-font-size)]`, `font-[number:var(--app-font-weight)]` and `[font-style:var(--app-font-style)]`
  when needed. Existing `text-*`, `font-medium`, `font-semibold`, `font-bold` and `italic` utilities remain explicit overrides.
  Inter is optional (not bundled); preserve the system fallback stacks and do not add a remote font dependency.
- Keep prompt-engineering behaviour in data files (`rules/`, `targets/`) rather than in engine code.
- New providers implement `Provider` from `src/types.ts`, are registered in `providers/index.ts`, and get a test with a fake `fetch` or a fake executable (see `test/providers.test.ts`).
- Engine tests use `ScriptedProvider`; never call a real model in tests.
- Treat empty `.env` values as unset (see `createProvider`).

## Boundaries

Always:
- Run `npm test` and `npm run typecheck` before saying you're done.
- When asked to build or run Docker, use `docker compose up -d --build --force-recreate` (never a bare `docker build` or `docker compose up` alone), so a new image is built and the running container is replaced. Then check http://localhost:8788 serves the new UI.
- Keep `.env.example` and the README's `.env` table in sync when you add or rename a setting.
- Keep existing features working: clarifying questions, target formatting derived from server-side `PROMPT_PROVIDER`, copy, history (`localStorage` key `pi.history`), theme toggle.

Ask first:
- Adding a dependency, a linter or formatter, CI, or a new app or package.
- Changing the API routes or response shapes (the `apps/web/src/api.ts` types must match).
- Changing the engine pipeline steps or the scoring rules in `score.ts`.
- Changing `prompts.ts`, `rules/` or `targets/` without running `npm run eval` before and after and reporting both scores.
- Editing or removing existing cases in `evals/cases.json` (adding cases is fine; changed cases make runs incomparable).
- Any layout change beyond what was asked. The user has given specific layout feedback before.

Never:
- Read, print or commit `.env`, or put API keys or tokens (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`) in code, logs or docs.
- Send `ANTHROPIC_API_KEY` to the `claude-code` provider's child process. It is stripped on purpose so the user's Claude plan is used.
- Call paid model APIs from tests. `npm run eval` is not a test; run it only when asked or when changing engine prompts.
- Commit `node_modules/` or `dist/`.

## Workflow

- Default branch: `main`.
- TODO: branch naming and commit message conventions are not established. Ask the user.
- TODO: no remote or PR process is set up yet (a private GitHub repo `prompt-improver` was planned but doesn't exist).
- The user reviews and commits changes themselves. Don't commit unless asked.

## Definition of done

- `npm test` passes and `npm run typecheck` is clean.
- `npm run build` succeeds.
- For UI changes: checked in the browser in both light and dark themes at 1280, 1440 and 1920 px, with no overflow or clipped content.
- Docs (`README.md`, `.env.example`, this file) are updated if commands, settings or structure changed.
