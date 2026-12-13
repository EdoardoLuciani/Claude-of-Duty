# Rooted shrub

`build.py` authors the desert shrub: tapered stems with folded leaf cards that map the world
foliage texture. It bakes to the checked-in text mesh `tools/worldgen/shrub-meshes.ts`.
`props.ts` registers the stems as `shrub` and the cards as its companion `shrub_leaves`;
neither collides. Normal builds never run Blender.

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/shrub/build.py -- \
  --output tools/worldgen/shrub-meshes.ts
bun tools/export-world.ts
```

The bake is seeded and deterministic: `cmp` a scratch rebuild against the checked-in file.
