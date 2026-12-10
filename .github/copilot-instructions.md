# GitHub Copilot instructions

The full, canonical guidance for this repo is in [`AGENTS.md`](../AGENTS.md). Read it before making changes. The essentials:

- TypeScript npm-workspaces monorepo: `packages/core` (prompt engine), `apps/server` (Node `http` API), `apps/web` (React 19 + Vite + Tailwind v4).
- Web app only, desktop only: no mobile breakpoints or responsive rules.
- Commands from the repo root: `npm run dev`, `npm test`, `npm run typecheck`, `npm run build`.
- Relative imports in core and server end in `.js` (NodeNext). 2-space indent, double quotes, semicolons.
- Web UI: Tailwind utilities, reuse `apps/web/src/components/ui.tsx`, add a `dark:` variant to every colour.
- No new dependencies without asking. Never read or commit `.env` or any API key or token. Tests never call real models.
