# Weapon kit

Bakes a gun's named parts into one 2048² atlas (color, normal, and occlusion/roughness/metalness)
on top of [`prop_kit/`](../prop_kit/README.md). Recipes model ordinary Blender objects in metres;
`Workshop.run` then replaces their meshes in place, so clips, checks and export see the final parts.

- `bake.py`: `Workshop` unwraps, hides, packs and bakes; `join` merges finished parts into one
  draw, drops faces nothing can see and keeps vertex groups; `spares` copies a magazine's parts.
- `finishes.py`: the finishes and palette the guns share. Use its `phosphate`, `sight` and `copper`
  as they are, so a retune reaches every gun.
- `detail.py`: `Detail` places what only the bake has: slots, pins, screws, knurling, lettering, rail codes.
- `solids.py`: millimetre part builders (`plate`, `turned`, `bore`, `window`) and the folding irons shared by the EVOLYS and AX338.
- `actions.py`: `Actions` keys a gun's parts and both hands into its named clips. `export.py`: the glTF export.
- `shapes.py`: outlines with a machined rim or eased corners. `charts.py`: UV charts.

Authoring rules:

- Take colors, markings and wear from the photographs each gun's README links. Marks are mostly
  engraved without paint (`CUT`), and metal shows only at a coated finish's `knocks`.
- A bevel modifier of .7 mm or more keeps one chamfer in the mesh. Smaller ones exist only in the
  normal map, so don't spend geometry on them. Where a hand or mount needs the exact surface, stay
  under that width.
- Model what breaks the silhouette or shows depth, and leave the rest to `Detail`.
- Repeated parts share texels automatically. Make a spare magazine with `spares`, which shares mesh data.
- Name parents that move away or are swapped in play in `apart`, or they shade and hide the others.
- Never leave two parts' faces flush: the bake sees no light between them and turns black.
- Keep a finish's `edge` below the wall thickness, or a thin shell wears to bare metal.
- Give `glow` the parts that emit light, by name prefix; the kit maps emission over their charts alone.
- `density` weighs a part's texels by how close it comes to the eye. Sights and receivers lead.
