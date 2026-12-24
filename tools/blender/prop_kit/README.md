# Prop kit

Bakes detailed small props down to one low-poly mesh set and one atlas: color, normal, and
occlusion/roughness/metalness. Recipes author in millimetres and describe each part once.

- `shapes.py`: parametric solids and sheets with their UV charts. A shape is a function of a
  `Level`; `q(low, high)` picks its counts, so one description gives the runtime mesh and its
  detailed twin.
- `finishes.py`: procedural finishes with edge wear, tarnish and dust, and `Ink` artwork
  projected onto them.
- `bake.py`: `Asset` collects parts, packs one atlas, bakes the twins, then bakes occlusion
  over the assembled prop and gathers dirt where parts meet.

Authoring rules:

- Parts with one `share` key reuse the texels of the first. Repeated parts should share.
- `part.detail()` adds what only the bake sees: rivets, welds, recesses, print.
- `cage` is how far the twin may stand off the runtime mesh. Rays that miss it are filled in
  from their neighbours, so a large miss shows as a smear: raise the cage.
- Keep a finish's `edge` below the wall thickness, or a thin wall wears to bare metal.
- The longest chart bounds the texel density. Split long wall strips with `seams`.
- List groups that move away in play in `bake(apart=...)`, so they don't shade the others.
- `--quick` drafts at half resolution in seconds.
