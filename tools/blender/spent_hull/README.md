# Spent shotgun hull

Inert M590 casing for the FX pool, built from an empty scene with vertex finishes only (no
maps or UVs).

```sh
out=$(mktemp -d)
blender -b -t 2 --python-exit-code 1 --python tools/blender/spent_hull/build.py -- --output "$out"
blender -b -t 2 "$out/spent12g.blend" --python-exit-code 1 --python tools/blender/spent_hull/check.py
bun tools/blender/spent_hull/cook.ts "$out/spent12g.glb" "$out/spent12g.runtime.glb"
```

`cook.ts` publishes the native bytes unchanged, because gltfpack drops the custom
`_SHELLPBR` attribute (metalness/roughness), and it enforces size limits. `spent12g` is a
single mesh in a reference basis, centred on its length with the mouth +Y; `weapon:shell`
scales it to the M590's proportions.
