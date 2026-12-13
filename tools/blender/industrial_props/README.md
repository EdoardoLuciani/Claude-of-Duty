# Industrial world props

`build.py` authors the precast concrete barrier as a closed solid with cut fork pockets.
It bakes to the checked-in text mesh `tools/worldgen/industrial-props-meshes.ts`, which the
world uses for both visuals and collision; normal builds never run Blender.

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/industrial_props/build.py -- \
  --output tools/worldgen/industrial-props-meshes.ts
bun tests/smoke/smoke-industrial-props.ts
```

The bake is deterministic: `cmp` a scratch rebuild against the checked-in file. Commit the
recipe and text mesh together, never binaries.
