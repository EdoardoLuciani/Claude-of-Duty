# Player arms, bandage and wound

Blender owns the gloves, sleeves and maps; gameplay owns finger poses
(`src/weapons/hand-poses.ts`), trajectories, IK, healing and events.

```sh
blender -b --python-exit-code 1 --python tools/blender/player_arms/build.py
blender -b --python-exit-code 1 --python tools/blender/player_arms/bandage.py
bun build/models.ts arms
```

Build arms before the bandage: it measures the finished `Glove` and `Sleeve`. `textile.py`
weaves the bandage's crepe and `wound.py` paints the torn sleeve and gash. The GLB skips the cook,
which would reorder the strip's triangles; the runtime reveals them in winding order. The native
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
7. `rig.py`: armature and weights.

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

### Bandage

Only the generated `src/weapons/bandage-path.ts` is committed.

- `Bandage_wrap`, `Bandage_pad` and `Bandage_wound` sit in the left forearm's space at full arm
  scale. `Bandage_roll`, `Bandage_clip` and `Bandage_pouch` are centred on their axle, X.
- The laid strip leads the motion: the free cloth runs along the tangent of the last laid row to
  the roll, and the right hand is placed where the roll is. Rows start on the wound, turn over the
  far side and must keep a monotonic azimuth.
- The wound's packed map stores when blood reaches each texel in its red channel, not occlusion.
- `src/weapons/bandage-motion.ts` keys the performance. After changing it or the grip poses, check
  that the right forearm still passes around the left fist, not through it.
