# World architecture

The building kit: window and door surrounds, joinery, shopfronts, ironwork, cornices, balconies and
stairs (`facade.py`), the city gate (`gate.py`), the distant town (`vista.py`) and the desert and
mountains around it (`country.py`).

```sh
blender -b --python-exit-code 1 --python tools/blender/world_architecture/build.py -- out.json
bun tools/export-world.ts  # bakes the kit when it changed, then builds the maps
```

`tools/worldgen/blender-meshes.ts` runs the recipe and caches the result. `tools/worldgen/kit.ts` and
`buildings.ts` decide where modules go and stretch them to each opening.

## Authoring

A module is a function that adds parts to a `kit.Module`.

- Units are metres. The opening or run is centred on x = 0, the front faces -Y and the wall face is
  y = 0. `@module((w, h))` names the opening it was drawn for; refitting moves the ends and keeps
  mouldings their size.
- Each part names a finish from `src/world/palette.ts`.
- `solid=True` parts also become collision, navigation and light blockers. Leave ornament non-solid.
- **Solid masonry must cross a whole metre of height or be thicker than the light bake's one-metre
  grid.** A thin solid course between two grid rows bakes black.
- `hide` drops faces buried in the wall. Bevel every visible edge: the narrow bevel faces carry the
  wear that chips paint and bleaches stone.
- Vertex colours hold wear, grime and occlusion, computed at export.
- Repeated pieces (grilles, balusters, lattice) dominate the triangle count; keep their sides low.
