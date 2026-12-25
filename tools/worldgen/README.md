# World editing map

This directory is the world source. Dev, build and tests regenerate stale
`public/models/world/` products, which are not committed. Runtime behavior lives in
`src/world/`.

- `level/layout.ts`: streets, buildings, rooms, gates, balconies and rubble piles.
- `level/frontages.ts`: playable facade bays, windows, shutters and awnings. A playable
  floor needs one entry per bay on each facade.
- `level/pavement.ts`: ground surfaces.
- `level/room-fixtures.ts`: room pieces that need the building around them, such as shelves,
  conduits and lights; goods use offsets from their support. Fixtures fail the bake when their
  wall or clearance is gone.
- `level/roof-fixtures.ts`: aerials and laundry.
- `level/config.ts`: transform and spawns. `level/intel.ts`: intel sites.
- `level/training*.ts`: Training Grounds geometry, targets, station and markings.
- `level/placements/`: every free-standing prop, one `PlacementRow` per line. Geometry that hangs
  off a prop, such as a stall canopy or a lamp's light, reads its transform with `placed()`.
  Dust under a prop comes from its `skirt` in `props.ts`.
- `buildings.ts` and `kit.ts` assemble facades from the modules in
  [world_architecture](../blender/world_architecture/README.md); model building parts there.
- `dressing.ts`, `interiors.ts`, `ground.ts`.
- `props.ts`: how each prop behaves. Its shape and finish come from the Blender recipe in
  [world_props](../blender/world_props/README.md); don't model props here. A changed recipe
  needs Blender for the next export.
- Surface appearance: [`src/world/palette.ts`](../../src/world/palette.ts).

Records use level-space metres, degrees and unique instance IDs. `placement.ts` owns ID checks
and transforms. The bake places every row as written, so keep doorways and stairs clear.
Placements carry no color; author finishes in the palette or the prop recipe.

**Determinism.** Procedural detail draws only from `keyedRng(...)` streams named after the
owning element (building, facade, room, set piece), so an edit re-rolls only that element.
Never share a stream across elements, and seed from authored identities, not computed
coordinates. `smoke-world-locality.ts` and `smoke-world-seed-stability.ts` enforce this.

**Collision.** Support, collision and navigation use canonical geometry. Mark visual-only
pieces at assembly so they never enter collision or navigation. Never author separate
collision meshes.

## Add a playable map

1. Author geometry and metadata with `Assembler`.
2. Add an entry to [`src/core/playable-maps.ts`](../../src/core/playable-maps.ts) with a
   unique ID and bundle directory. The root bundle is reserved for Survival.
3. Register its builder under the same ID in `playable-builds.ts`.

Optional range markers (`WORLD.MARKERS.RANGE_STATION`, `RANGE_TARGETS`, `COURSE`) enable
the market counter, impact marks and parkour circuit in any mode. Derive them from the
same data as the geometry. Only Survival bundles bake navigation.

## Commands

```sh
bun tools/export-world.ts                # build and validate all bundles
bun tools/export-world.ts --check        # verify a fresh rebuild matches local output
bun tools/export-world.ts --force        # rebuild unchanged inputs
bun tools/export-world.ts --out=/tmp/w   # isolated output
bun tools/check-prop-support.ts          # report floating props (--gap, --json, --check)
```

The sky transfer is cached in `.cache/sky-transfer` and reused while its collision, charts,
transfer code and solar site match. `source-hash.ts` hashes the exporter and its imports;
changing it rebuilds every bundle. `bun tests/e2e/sky-reference.ts` checks the transfer on
the native renderer.
