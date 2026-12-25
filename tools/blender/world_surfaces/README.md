# World surfaces

Every tiling surface of both maps: masonry, paving, ground, timber, metal, cloth and scrub.
`layers.py` holds one function per surface and `tile.py` the wrapping sculpting tools.

```sh
blender -b --python-exit-code 1 --python tools/blender/world_surfaces/build.py                # all
blender -b --python-exit-code 1 --python tools/blender/world_surfaces/build.py -- plaster brick # PNGs
bun tools/build-assets.ts  # rebuild what is stale and cook it
```

The full build writes a GLB with one carrier triangle per surface, cooked to
`models/props/world-surfaces.runtime.glb`. Naming surfaces writes preview PNGs instead.

## Authoring

A layer sculpts a height field in metres, then paints from it, so dirt, wear and cracks follow the
relief. It returns `surface(...)`:

- Albedo is linear. Keep a surface neutral when `src/world/palette.ts` tints it.
- `metal=` replaces occlusion with metalness; `maskMetal` in `src/materials/library.ts` must match.
- Every field must wrap. Build from `noise`, `voronoi`, `courses`, `scatter` and `cracks`, whose
  frequencies are whole cycles per tile.
- `@layer(metres, color, relief)` sets the tile size and how far each map is shrunk. The runtime
  reads the tile size and relief depth from the GLB. The cooked file must stay under the 25 MiB
  that Cloudflare Pages accepts, and relief maps are the bulk of it.
- Avoid one eye-catching feature per tile: it reads as a repeat across a facade.
- Use NumPy only; the Blender archive has no SciPy.

Shading settings live in `src/materials/library.ts`, and tints, tile scale and what shows through worn
paint or render in `src/world/palette.ts`.
