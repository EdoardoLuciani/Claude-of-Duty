# Procedural soldiers

`build.py` builds seeded soldiers from an empty Blender 5.3.0 scene; any uint32 seed works.

- **Vanguard:** covered helmet, goggles, fabric wrap, full carrier, carbine.
- **Irregular:** headwrap, shades, chest rig, wood-furniture AK.
- **Breacher:** bare helmet, parked goggles, hard half-mask, full carrier.

`src/ai/rig.ts` and `soldier.ts` own the rig, variants and surfaces; `src/ai/textures.ts`
owns material palettes. `reference.ts` serializes that calibration for the build. Blends are
review products, never inputs.

## Regenerate

```sh
bun tools/blender/soldiers/export.ts --output /tmp/soldier-review   # optional --seed, --blender
# After in-engine review, publish the canonical products:
bun tools/blender/soldiers/export.ts --output "$(pwd)/.cache/blender/soldiers"
bun tools/export-models.ts
```

`export.ts` builds every variant, then encodes meshes with Three's GLTFExporter, not Blender's
exporter, to keep the canonical 25-bone order, float colors and tiny weights. It publishes
`<name>.blend/.glb/.json` and writes `manifest.json` last. The manifest binds source, tool
versions and product hashes. Missing, stale or corrupt products fail with a regeneration
command; there is no fallback. Run one export per worktree at a time.

`export.ts` also exports the reader API used by the asset pipeline: `loadCommittedSoldiers()`,
`ASSET_ROOT`, `SOURCE_INPUTS`, `soldierInputPaths()` and `soldierProductPaths()`. Reading never
invokes Blender.

## Inspect the intermediate authoring payload

```sh
E=/tmp/soldier-review
bun tools/blender/soldiers/reference.ts "$E/reference.json"
for V in vanguard irregular breacher; do
  blender -b -t 2 --python-exit-code 1 --python tools/blender/soldiers/build.py -- \
    --reference "$E/reference.json" --output "$E/$V-a" --variant "$V" --seed 1592594996
  # Repeat into $V-b (same seed) and $V-c (seed 1592594997), then:
  python tools/blender/soldiers/check.py "$E/reference.json" \
    "$E/$V-a/$V.mesh.json" "$E/$V-b/$V.mesh.json" "$E/$V-c/$V.mesh.json"
done
```

`check.py` validates attributes, disjoint surfaces, normalized skinning, rigid rifle
geometry near sockets, bounds, triangle budget and repeatability. It is structural
acceptance only.

Coordinates are actor metres, Y-up, facing +Z; Blender basis is `C(x,y,z)=(x,-z,y)`. Joints
keep runtime RIG order. The runtime actor owns overall scale; `bulk` and `wide` tune
proportions around fixed bind anchors. UV0 is metres over the material tile size; linear
vertex colors encode part dyes, multiplied at runtime by the variant tint and texture
albedo.
