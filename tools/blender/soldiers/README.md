# Enemy soldiers

Sculpted, draped and baked from code: no external meshes or textures.

- **Vanguard:** covered helmet, goggles, shemagh, plate carrier, carbine.
- **Irregular:** headwrap, shades, shemagh, chest rig, AK with wood furniture.
- **Breacher:** bare helmet with parked goggles, half mask, heavy carrier with shoulder and
  groin armour, carbine.

```sh
blender -b --python-exit-code 1 --python tools/blender/soldiers/build.py -- vanguard
bun build/models.ts vanguard
```

The build also leaves the three atlas maps next to the GLB in `.cache/blender/soldiers/<name>/`.

## Recipe

1. `rig.py`: the skeleton (`skeleton.json`), the rifle's frame in the hands, and skin weights. Soldiers are sculpted in this aiming pose.
2. `forms.py`: signed-distance shapes on top of `player_arms/sculpt.py`.
3. `cloth.py`: settles slack cloth over the body, giving `uniform.py` its folds.
4. `surfaces.py`: prints, wear, dust, and the `Part` every module returns.
5. `uniform.py`, `gear.py`, `hands.py`, `head.py`, `rifle.py`: the parts. `loadouts.py` picks
   them and the palette per variant.
6. `../project.py`: traces each sculpt onto its reduced surface, one ray per texel.
7. `motion.py`: every animation clip, on the same skeleton. It saves `motion.blend` to edit and
   exports `motion.glb`, which all variants share. The game only plays and blends the clips.
8. `build.py`: runs the parts in parallel, reduces, unwraps, packs one atlas, projects, skins
   and exports the levels of detail.

A part's `triangles` is its budget at the finest level. `hide` removes surface buried under
other parts after the reduction. The build fails if a chart loses its texel density or a lighter
level loses its shape.

## Runtime contract

- Actor metres, +X left, +Y up, +Z forward; the runtime owns overall scale.
- Meshes `LOD0`, `LOD1`, … share one skin and material and are ordered finest first.
- Bones carry the names in `skeleton.json`, in any order. Empties `muzzle`, `foregrip`, `magBottom` and
  `ejection` mark the rifle.
