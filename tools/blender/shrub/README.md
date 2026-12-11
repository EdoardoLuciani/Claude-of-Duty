# Rooted shrub

`build.py` authors the shared desert shrub in Blender. Slender stems rise from a
buried taproot in a vase and carry upward side shoots; each is a tapered sweep
along a gently wandering centreline. Leaf cards spiral up the outer part of every
shoot, smaller towards the tip, and fold along the midrib with a drooping tip.
Each card maps one leaf of the world foliage texture with U running from base to
tip.

`tools/worldgen/shrub-meshes.ts` is the checked-in text bake. `props.ts` registers
the stems as the `shrub` prototype on the `shrub_bark` palette and the cards as
`shrub_leaves` on the cutout `shrub_leaf` palette, and paints ambient occlusion
into the low inner crown. Both palettes use the foliage surface, so neither
collides. `shrub_leaves` is the companion of `shrub`, so every shrub placement
also places its leaves.
Dev, CI and clean world builds do not run Blender.

Rebake from the repository root with Blender 5.3.0, then rebuild the world:

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/shrub/build.py -- \
  --output tools/worldgen/shrub-meshes.ts
bun tools/export-world.ts
```

The recipe is seeded. A fresh run produces identical text, so `cmp` a scratch
bake against the checked-in file to check it. Do not commit `.blend` files or
renders.
