# Asset and world editing map

Where to edit each asset. Each recipe's README owns its contract and commands. Run commands
from the repo root after `bun ci`. `bun run test` is not asset acceptance; use Blender
checks and in-engine review.

## Source and products

- **`tools/`**: offline generation and cooking. Each `tools/blender/<asset>/` holds Python
  source and a README.
- **`src/`**: runtime. `src/weapons/authored/<weapon>/` holds committed hand calibration and
  the Blender manifest that weapon code imports.
- **`.cache/blender/`** (ignored): native Blender products (`.blend`, GLBs, bakes). Regenerated, never a fallback input.
- **`public/models/`** (ignored): cooked runtime products. Never hand-edit them.

Commit recipes, not products; attach review screenshots to PRs instead of committing them.
The start-menu backdrop [`public/images/last-light.webp`](../public/images/last-light.webp)
is static AI-painted art (GPT Image 2.6 Sunburst) based on
[this capture](screenshots/after-dark.webp). Audio and market-art provenance lives in
[`provenance/`](provenance/).

`bun run dev` and `bun run build` run `tools/build-assets.ts`, which rebuilds each stale
Blender asset, cook, procedural texture set and world product. Input hashes live in
`.cache/assets/`; `--force` rebuilds everything. `bun run build:ci` only builds the
world, which needs Blender when the prop or architecture recipe changed. Shared Blender workflow: [tools/blender/README.md](../tools/blender/README.md);
cooking: [build/README.md](../build/README.md).

## Weapons

Each weapon directory has `build.py` (authoring) and `check.py` (scene checks), usually with
`geometry.py`, `materials.py` and `actions.py`. Tuning lives in `src/weapons/defs.ts`;
runtime handling and IK stay in `src/weapons/`. All bake their finishes with
[`weapon_kit/`](../tools/blender/weapon_kit/README.md).

Weapon `<id>` (`m4`, `mcx`, `p320`, `evolys`, `mpx`, `ax338`, `m590`) is built by
`tools/blender/<id>/` and adapted at runtime by `src/weapons/<id>.ts`.

## Attachments and props

All in `tools/blender/`, cooked with `bun build/models.ts <id>`:

- [`attachments/`](../tools/blender/attachments/README.md): one recipe per optic, rail module,
  grip and muzzle device. Fit checks load built attachments through `attachment_source.py`.
- `world_props/`: every map prop and their shared atlas.
- `world_surfaces/`: the tiling surfaces of both maps.
- `world_architecture/`: the building kit, city gate, distant town and mountains.
- `m67/` grenade, `agm114r/` missile, `field_radio/`, `intel_case/`, `ammo_pickup/`,
  all baked with `prop_kit/`.
- `player_arms/`: arms, bandage and forearm wound.
- `soldiers/`: `vanguard`, `irregular` and `breacher`.
- Procedural FX textures and the blood on the lens: `bun tools/export-proc-textures.ts`.
- Market soundtrack (`public/audio/market-music.opus`, authored in `tools/market-music/`):
  committed offline-baked exception (not run by `tools/build-assets.ts` so dev and CI do not
  require `ffmpeg`); rebuild manually with `bun tools/export-market-music.ts`.

## World

Edit [`tools/worldgen/`](../tools/worldgen/README.md) for layout and placement,
[`world_architecture/`](../tools/blender/world_architecture/README.md) for building parts,
[`world_props/`](../tools/blender/world_props/README.md) for props and
[`world_surfaces/`](../tools/blender/world_surfaces/README.md) for surfaces. Tints and finishes are in
[`palette.ts`](../src/world/palette.ts). Compile with `bun tools/export-world.ts`.
