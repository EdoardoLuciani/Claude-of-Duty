# Asset and world editing map

Where to edit each asset. Each recipe's README owns its contract and commands. Run commands
from the repo root after `bun ci`. `bun run test` is not asset acceptance; use Blender
checks and in-engine review.

## Source and products

- **`tools/`**: offline generation and cooking. Each `tools/blender/<asset>/` holds Python
  source, a README and authored reference JSON.
- **`src/`**: runtime. `src/weapons/authored/<weapon>/` holds committed hand calibration and
  the Blender manifest that weapon code imports.
- **`.cache/blender/`** (ignored): native Blender products (`.blend`, GLBs, bakes). Never
  build inputs.
- **`public/models/`** (ignored): cooked runtime products. Never hand-edit them.

Commit recipes, not products; attach review screenshots to PRs instead of committing them.
The start-menu backdrop [`public/images/last-light.webp`](../public/images/last-light.webp)
is static AI-painted art (GPT Image 2.6 Sunburst) based on
[this capture](screenshots/after-dark.webp). Audio and market-art provenance lives in
[`provenance/`](provenance/).

`bun run dev` and `bun run build` run `tools/build-assets.ts`, which rebuilds each stale
Blender asset, cook, procedural texture set and world product. Input hashes live in
`.cache/assets/`; `--force` rebuilds everything. `bun run build:ci` skips Blender and only
builds the world. Shared Blender workflow: [tools/blender/README.md](../tools/blender/README.md);
cooking: [build/README.md](../build/README.md).

## Weapons

Each weapon directory has `build.py` (authoring) and `check.py` (scene checks), usually with
`geometry.py`, `materials.py` and `actions.py`. Tuning lives in `src/weapons/defs.ts`;
runtime handling and IK stay in `src/weapons/`.

| Weapon | Recipe                                | Runtime adapter                         |
| ------ | ------------------------------------- | --------------------------------------- |
| M4     | [`m4/`](../tools/blender/m4/)         | [`m4.ts`](../src/weapons/m4.ts)         |
| MCX    | [`mcx/`](../tools/blender/mcx/)       | [`mcx.ts`](../src/weapons/mcx.ts)       |
| P320   | [`p320/`](../tools/blender/p320/)     | [`p320.ts`](../src/weapons/p320.ts)     |
| EVOLYS | [`evolys/`](../tools/blender/evolys/) | [`evolys.ts`](../src/weapons/evolys.ts) |
| MPX    | [`mpx/`](../tools/blender/mpx/)       | [`mpx.ts`](../src/weapons/mpx.ts)       |
| AX338  | [`ax338/`](../tools/blender/ax338/)   | [`ax338.ts`](../src/weapons/ax338.ts)   |
| M590   | [`m590/`](../tools/blender/m590/)     | [`m590.ts`](../src/weapons/m590.ts)     |

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/m4/build.py -- \
  --output /tmp/m4-review --quick
blender -b /tmp/m4-review/m4a1-block-ii.blend --python-exit-code 1 \
  --python tools/blender/m4/check.py
bun build/models.ts m4 /tmp/m4-review
```

## Attachments and props

All in `tools/blender/`, cooked with `bun build/models.ts <id>`:

- Optics: `exps3/`, `acog/`, `railway/`, `scope/`. Rail: `tor_mini/`, `tlr_rm1/`.
  Grips: `foregrips/`. Muzzle: `muzzle_brakes/` and one suppressor recipe per can,
  sharing `can.py`. Fit checks load built attachments through `attachment_source.py`.
- `m67/` grenade, `field_radio/`, `intel_case/`, `ammo_pickup/`, `spent_hull/`.
- `player_arms/`: arms and bandage.
- `soldiers/`: staged by `bun tools/export-models.ts`.
- Procedural AI/FX textures: `bun tools/export-proc-textures.ts`.

## World

Edit [`tools/worldgen/`](../tools/worldgen/README.md), not a Blender scene. Prop shapes are in
`props.ts`/`dressing.ts`, buildings in `buildings.ts`/`kit.ts`/`interiors.ts`, and the
shared appearance palette in `src/world/palette.ts`. Compile and validate with
`bun tools/export-world.ts`.
