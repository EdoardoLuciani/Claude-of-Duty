# Player arms and bandage

Blender owns the gloves, sleeves, maps and finger poses; gameplay owns trajectories, IK,
healing and events.

```sh
blender -b --python-exit-code 1 --python tools/blender/player_arms/build.py
blender -b --python-exit-code 1 --python tools/blender/player_arms/bandage.py
bun build/models.ts arms
```

Build arms before the bandage: it measures the finished `Glove` and `Sleeve`. `textile.py`
weaves the bandage's crepe. Its GLB skips the cook, which would reorder the strip's triangles;
the runtime reveals them in winding order. The native
export stays in `.cache/blender/player/arms/arms.glb`; the gltfpack cook writes the KTX2
runtime `public/models/player/arms.glb`. Weapon builds load the arms scene for their grips.

## Recipe

`build.py` runs the modules in this order:

1. `skeleton.py`: joint layout, also used by `review_hands.py` and repeated in
   `src/weapons/arm-controls.ts`. Moving a joint invalidates every authored weapon grip.
   `THUMB_REST` binds the thumb hanging below the palm, nail outward, the way grips use it. Pose
   grips within about a quarter turn of it: a thumb rolled further about its own axis wrings the
   skin at its base, and near a half turn the web flips (weapon builds reject that).
2. `sculpt.py`: signed-distance modelling, surface extraction, trims and seams.
3. `glove.py`: hand anatomy, then the glove's panels, armour, stitching and creases. Weapon
   grips are fitted to its volume: after changing it, rebuild, then run every weapon's `check.py`
   and `attachments/fit_foregrips.py`.
4. `drape.py`: cloth solver that drapes a slack tube over the forearm. `sleeve.py` adds
   hems, seams, the cuff tab and camouflage.
5. `detail.py`: tileable fabric slopes, two fabrics per texture.
6. `build.py`: retopology, UVs, maps projected from the sculpts by `../project.py`, materials and
   export.
7. `rig.py`: weights. `poses.py`: per-digit closing curves and the generated hand poses.

## Runtime contract

- One mesh and one material per surface, `Glove` and `Sleeve`. The runtime merges them and
  stacks their maps into one texture array per slot, so each slot keeps one size and format.
  `Sleeve` is the surface that shows blood.
- Atlas UVs stay inside the unit square; whole U steps select the array layer.
- The occlusion/roughness map's blue channel chooses between a surface's two fabrics. The
  fabric slopes ride in the clearcoat-normal slot on the second UVs; no coat is shaded.
- Tangents are exported. The right arm mirrors the left and flips their handedness.
- `*_flex`, `thumb_web`, `elbow_flex` and `wrist_flex` turn by half their joint's angle, which
  keeps volume under linear skinning. Finger spread turns a knuckle and its twin alike. The
  runtime drives the same bones.
- `pinHook` threads the M67 pull ring; the left wrist in `GRENADE_HOLD` is solved from it.
  `grenade` closes the right hand on the ball at the held scale.

Only `pose-reference.json` and the generated `src/weapons/` pose and bandage-path files are
committed. Keep the bandage's support joints, helix timing, clearance and cancellation.
