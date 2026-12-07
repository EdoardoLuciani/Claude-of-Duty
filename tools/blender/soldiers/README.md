# Procedural soldiers

Authoritative geometry: [`tools/blender/soldiers/build.py`](build.py).
The recipe builds factory-empty with Blender **5.3.0** and supports all uint32
seeds. Native primitives, sewn cloth sections and modifiers replace the old
TypeScript builder; visual differences are intentional, not a pixel-perfect port.

- **Vanguard:** covered helmet, down goggles, fabric wrap, full carrier and carbine.
- **Irregular:** tied headwrap, shooting shades, chest rig and long wood-tone AK.
- **Breacher:** bare helmet, parked goggles, hard half-mask and full carrier.

`src/ai/rig.ts` and `soldier.ts` remain the rig, variant and surface authorities.
`reference.ts` serializes that calibration explicitly. Geometry generation reads
no old GLB, blend or cached mesh. Editable blends are review products, not fallback
inputs; put lasting edits into the recipe. Runtime IK, animation, textures,
materials, hitboxes and AI logic retain their existing owners.

## Regenerate and review

```sh
# First author into an empty absolute scratch directory:
bun tools/blender/soldiers/export.ts --output /tmp/soldier-review
# Optional --seed 0x5eed1234 --blender /absolute/path/to/blender
# After structural, in-engine material and pose review, regenerate canonical files:
bun tools/blender/soldiers/export.ts --output "$(pwd)/.cache/blender/soldiers"
bun tools/export-models.ts
bun run test
bun run build
```

The explicit author command stages the complete family before publishing
`<name>.blend`, `<name>.glb`, `<name>.json` and the final `manifest.json`.
Three.js GLTFExporter encodes newly generated mesh data, preserving canonical
joint order, FLOAT colors and four weights without Blender exporter hooks or GLB
repair. The five weapon sockets derive from the authored rifle frame.

The manifest binds declared source content, Three revision and product hashes.
Source text and JSON hashes normalize LF/CRLF; binary hashes remain exact.
Changing a declared recipe/calibration input requires regeneration. Missing,
stale or corrupt products fail visibly rather than silently rebuilding/falling
back. Products are ignored, not committed: `bun run dev` / `bun run build`
regenerate them when inputs change, then stage GLB/JSON to ignored public URLs.

Same-host repeated generation is checked; blend bytes need not match and there
is no cross-platform bitwise or old-pixel guarantee. Rig/skin/surface/socket
contracts, runtime material acceptance and real animation/ladder clearance checks
remain required. Commit the recipe; never hand-edit the manifest or runtime files.

## Native authoring

`vanguard`, `irregular` and `breacher` are supported; unknown names and rifle
styles fail explicitly. Python owns geometry; dev/build generate the ignored
products in `.cache/blender/soldiers/` (via `tools/build-assets.ts`). `bun tools/export-models.ts`
validates and stages GLB/JSON into the ignored `public/models/soldiers/` directory. No mesh
product is an authoring input.

The runtime reference's feature flags select covered/bare helmets, down/parked
oval goggles, tied cloth headwrap, shooting shades, fabric wrap/hard half-mask,
visible beard edges, knee pads, full carrier/thin chest rig and carbine/long AK.
Both rigs have actual panels, straps and loaded pouches; the AK has fixed
wood-tone laminate furniture, a curved magazine, gas tube and iron sights.

## Author and cook the complete family

```sh
bun tools/blender/soldiers/export.ts --output /absolute/scratch/soldiers
# Optional: --seed 0x5eed1234 --blender /absolute/path/to/blender
```

This explicit command requires Blender **5.3.0**. The executable defaults to
`BLENDER` or `blender`; the seed defaults to uint32 `0x5eed1234`. It computes a
reference in an owned temporary directory, factory-empty builds all registered
variants, then encodes their new packed meshes with the existing Three
GLTFExporter assembly. It never reads a previous blend/mesh/GLB as generation
input. Temporary reference/mesh payloads are removed even on failure.

Products are flat `<name>.blend`, `<name>.glb`, `<name>.json`, plus one
`manifest.json`. All three variants finish staging before any product is
published. Each file uses a same-directory temporary write and rename; the
manifest is published last. An authoring attempt invalidates the old manifest
up front, so failures—including publication failures—cannot leave an apparently
valid success marker. Already published files are not rolled back; without the
manifest the reader refuses the family. Use one authoring writer per output
directory. Blend binary bytes may differ between runs; runtime GLB/JSON bytes
are deterministic on the tested host. Manifest differences may therefore include
blend hashes, but contain no timestamps or absolute authoring/output paths.

### Bun reader boundary

`export.ts` exports these direct Bun APIs for the parent exporter:

- `loadCommittedSoldiers(directory = ASSET_ROOT)` returns
  `[{ name, glb: Buffer, json: Buffer, meta }]` for the entire registry.
- `ASSET_ROOT` is the canonical `.cache/blender/soldiers/` directory.
- `SOURCE_INPUTS` lists relative sources; `soldierInputPaths()` returns
  absolute paths for an outer cache's dependency list.
- `soldierProductPaths()` returns manifest + GLB/JSON paths for the
  outer cache. Editable blends are not runtime dependencies.

Run the CLI above to author a family; only that command invokes Blender.

The reader checks manifest version, uint32 seed, current source hash, pinned
Blender/Three versions, exact catalog, GLB/JSON SHA256, GLB header/length, and
canonical metadata/positive statistics/five finite sockets. It never invokes
Blender or reads large blend binaries. Missing, stale or corrupt products fail
with a regeneration command—there is no public-product/procedural fallback.
Imports are side-effect-free, and reading works with `BLENDER=/missing` and no
Blender in `PATH`. The normal exporter retains its atomic writes, cache
invalidation and missing-output recovery. It takes no lock: run one export per
worktree at a time. Source or formatting changes in declared
inputs require final products to be regenerated afterward.

The cook validates finite float32 attributes, unit normals, normalized ordered
four-joint weights, canonical 25-bone indices, complete disjoint surfaces and
mesh statistics before allocating Three resources. It disposes owned geometry,
materials and skeleton even when encoding fails. This is a deliberate exception
to the weapon guide's stock Blender glTF boundary: Python owns generation;
Bun GLTFExporter preserves canonical bone order, tiny weights and float colors.
There are no stock-export repairs, exporter hooks or runtime material adapters.

## Inspect the intermediate authoring payload

```sh
E=/tmp/soldier-review
bun tools/blender/soldiers/reference.ts "$E/reference.json"
for V in vanguard irregular breacher; do
  blender -b -t 2 --python-exit-code 1 --python tools/blender/soldiers/build.py -- \
    --reference "$E/reference.json" --output "$E/$V-a" --variant "$V" --seed 1592594996
  # Repeat in separate processes with empty output directories $V-b (same seed),
  # $V-c (1592594997), then:
  python tools/blender/soldiers/check.py "$E/reference.json" \
    "$E/$V-a/$V.mesh.json" "$E/$V-b/$V.mesh.json" "$E/$V-c/$V.mesh.json"
done
# Also build/check each variant with seeds 0, 1 and 4294967295.
```

`reference.ts` computes only public runtime rig/registry/material calibration;
its import does not create soldier geometry or write files. `build.py` also has
no import-time scene mutation. Its explicit CLI starts factory-empty and saves
named, editable native components with bevel/normal/skin modifiers and the
25-bone bind armature, plus a packed mesh JSON. Cloth uses small sewn sections;
boots, anatomy, hardware and rifles use native primitives and modifiers. All
three variants stay below 25,700 triangles.

Coordinates are actor metres, Y-up, facing +Z, right at -X. Blender basis is
`C(x,y,z)=(x,-z,y)`. Edit bones use `C @ runtimeWorldMatrix`, not conjugation.
Only the preview scene is Z-up; packed attributes and weapon sockets return to
actor bind space. Joints retain canonical runtime RIG order (not Blender order).
Bindings use explicit local candidate chains, not global automatic heat weights.
No global variant scale is applied: the runtime actor owns that scale. `bulk`
changes torso/limb cross-sections and carrier/rig width/depth around unchanged
bind anchors. Optional `wide` changes anatomy and headwear width/fit together.
Positive finite tuning values are accepted; use modest human-proportion changes.
`scale` is preserved as metadata only. Seeds cover the full uint32 range using
Python's deterministic local RNG; the editable scene stores the seed as a string
because Blender's integer custom properties are signed. This is genuine seeded
authoring, not an attempt to match the old RNG stream.

UV0 is metres divided by the runtime material tile. Linear vertex colors encode
part dyes. Runtime multiplies them by the linear variant tint and by albedo
sampled from the sRGB texture array. `src/ai/textures.ts` owns the material
palettes; camouflage is not normalized against world brightness. Coated steel
and exposed chips share a layer with separate metalness. There is no authored
rim-darkening term. Preview materials are approximate, not runtime materials.
Positions use 10-micrometre authoring quantization, UVs and source corner normals
use 1e-4 quantization (normals renormalized), weights use 1e-6, then float32 packing.
Canonical native topology/corner ordering removes Blender primitive enumeration
noise. JSON integers express canonical U16 joint indices; the Bun cook must
select U16/U32 element indices according to vertex count. No stock glTF export,
repair, runtime adapter, or tiny-weight pruning is involved.

Review generated products in the game before publication; the ordinary exporter
only stages them and does not replace visual/animation acceptance. The checker
validates attributes, disjoint surfaces, normalized skinning, rigid rifle geometry near
sockets, bounds and separate-process repeatability; it is structural acceptance,
not appearance or ladder-motion acceptance. Same-host repeatability is tested;
there is no cross-platform bitwise guarantee or baseline pixel/array golden gate.
