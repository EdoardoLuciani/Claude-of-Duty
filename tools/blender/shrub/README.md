# Rooted shrub

`build.py` authors the shared desert shrub in Blender. Tapered stems are swept
along curves from a buried taproot, and each shoot forks once. Leaf cards follow
the same curves; each card maps one leaf of the world foliage texture with U
running from base to tip.

`tools/worldgen/shrub-meshes.ts` is the checked-in text bake. `props.ts` registers
the stems as the visual-only `shrub` prototype on the `wood_dark` palette and the
cards as `shrub_leaves` on the cutout `foliage` palette. Each shrub placement
has a matching leaves row with the same transform. Dev, CI and clean world builds
do not run Blender.

Rebake from the repository root with Blender 5.3.0, then rebuild the world:

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/shrub/build.py -- \
  --output tools/worldgen/shrub-meshes.ts
bun tools/export-world.ts
```

The recipe is seeded. A fresh run produces identical text, so `cmp` a scratch
bake against the checked-in file to check it. Do not commit `.blend` files or
renders.
