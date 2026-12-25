# World props

Every prop in both maps: street clutter, cover, furniture, fixtures, services, vegetation, the
car wreck and the Training Grounds equipment. One module per family (`containers`, `cover`,
`fixtures`, `furniture`, `services`, `nature`, `vehicle`, `training`, `debris`); `props.py` collects them.

```sh
blender -b --python-exit-code 1 --python tools/blender/world_props/build.py              # atlas
blender -b --python-exit-code 1 --python tools/blender/world_props/build.py -- out.json  # meshes
bun tools/build-assets.ts  # rebuild whatever is stale, cook it and export the world
```

`build.py` has two products from the same recipe:

- **Meshes.** Low-poly positions, normals and atlas UVs. `tools/worldgen/blender-meshes.ts`
  runs Blender when the recipe changed and caches the result, so the exporter and its tests
  use the same geometry.
- **Atlas.** Base color, Y-down normal and occlusion/roughness/metalness maps baked from the
  detailed twins, cooked to `models/props/world-props.runtime.glb`.

## Authoring

A prop is a function returning a `kit.Prop`. Each primitive adds a low-poly part and its
detailed twin; `hull` adds only the low part and `carve`, `stud`, `bead` and `text` only
detail, so spend triangles on the silhouette and everything else on the bake. `mats.py` holds
the shader materials, whose wear follows cavities and edges.

- Units are metres, +Z up, resting on z = 0. Fronts face -Y, which becomes +Z in the level.
- Parts with the same `share` key bake once. The first one bakes, so it must be exposed;
  turn or mirror the others with `p.at(...)` to point the baked faces outward.
- A box bakes its front, top and one end; the hidden twin of each repeats it.
- Dark or see-through patches mean the detail pokes out of the bake cage: raise `cage`.
- `text` takes the cap height and a face from `../marking_font.py`: `stamp` for stencils, `sans`,
  `oblique` and `square` for signs and brands.
- `debris.py` merges small props into gravel and clutter patches that reuse their baked charts.
  Place a patch instead of single stones or litter.
- `raw=True` props keep metre UVs for a tiling or transparent world material.
- Charts lay out at one density, scaled to fit the atlas. Lower a big prop's `density`
  before growing the atlas.

`tools/worldgen/props.ts` owns behaviour: impact surface, shadow, dust skirt and draw
distance. Placements were dressed against these sizes, so after a change run
`bun tools/check-prop-support.ts` and look at the prop in the engine.
