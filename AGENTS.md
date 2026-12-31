# Working in this repository

Browser FPS: **Three.js + Bun + WebGPU**. Setup: [README.md](README.md). Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing a subsystem.

## Workflow

- Conventional commits; push and open a PR against **develop**.
- For visual changes, attach before/after screenshots with `gh pr create --attach`
  (also `gh pr edit`, `gh pr comment`).
- Smallest direct implementation; no speculative abstractions or unrelated refactors.
- Update ARCHITECTURE.md or README.md when a documented contract changes.
  Describe current behavior without duplicating values from code.

## Validation

- `bun run verify` is the CI gate and must pass from a clean install.
- CI has no GPU: run `bun run test:e2e` locally for runtime or rendering changes, and look
  at `shots/e2e/`. For an intended visual change, check the diffs there, then commit the
  references that `bun run test:e2e --update` rewrites. Take other screenshots with
  `tools/capture.ts`; browser scripts launch through `launchChromium` in
  `tools/lib/browser-harness.ts`, whose flags keep WebGPU working.
- Run `bun tools/export-world.ts` when world or prop assets change.
- Extend existing tests for bug fixes and invariants before adding scripts.
  Don't test types, impossible inputs, source text, or one-off migrations, or add
  test-only exports to `src/`.

## Code and assets

- Use checked `.ts` for first-party runtime, test, tool, and world-authoring modules.
- No new dependencies; suggest one to the user instead. Keep runtime assets and WASM
  local, with no runtime network dependencies.
- Avoid hot-path allocations and keep draw calls and state changes low. For weapon
  changes, consider both definitions and animation/handling in `src/weapons/`.
- Never commit secrets (including `auth.json`-style files) or log credentials.
- Edit world source in `tools/worldgen/`, not generated assets. To avoid a full
  rebake in a fresh worktree, copy `public/models/` and `.cache/` from a sibling
  worktree; stale assets still rebuild.
- Never edit `dist/`, `shots/`, `node_modules/`, and `public/models/world/**`.
- Change `AGENTS.md`, `.github/workflows/*`, and package manifests only when the
  task requires it. Keep changes minimal; they need human review.
