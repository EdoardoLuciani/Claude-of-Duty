# Working in this repository

Browser FPS: **Three.js + Bun + WebGPU**. Setup and commands: [README.md](README.md). Read
[ARCHITECTURE.md](ARCHITECTURE.md) before changing a subsystem.

## Workflow

- Conventional commits; push and open a PR against **develop**.
- For visual changes, attach before/after screenshots with `gh pr create --attach`
  (also `gh pr edit`, `gh pr comment`).
- Make the smallest direct change. No speculative abstractions or unrelated refactors.
- Update ARCHITECTURE.md or README.md when a documented contract changes. Describe
  behavior; don't copy values from code.

## Validation

- `bun run verify` is the CI gate and must pass from a clean install.
- Run `bun tools/export-world.ts` when world or prop assets change.
- For bug fixes and invariants, extend existing tests before adding scripts. Don't test
  types, impossible inputs, source text or one-off migrations, and don't add test-only
  exports to `src/`.

## Code and assets

- Use checked `.ts` for first-party runtime, test, tool and world-authoring code.
- No new dependencies; suggest one to the user instead. Keep runtime assets and WASM
  local, with no runtime network dependencies.
- Avoid hot-path allocations and keep draw calls and state changes low. Weapon changes
  touch both definitions and animation/handling in `src/weapons/`.
- Never commit secrets (including `auth.json`-style files) or log credentials.
- Edit world source in `tools/worldgen/`, not generated assets. In a fresh worktree, copy
  `public/models/` and `.cache/` from a sibling to skip a full rebake.
- Never edit `dist/`, `shots/`, `node_modules/`, `public/models/world/**` or
  `.agents/skills/`.
- Change `AGENTS.md`, `.github/workflows/*` and package manifests only when required, and
  minimally; they need human review.
