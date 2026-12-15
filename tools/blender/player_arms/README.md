# Player arms and bandage

Blender owns the gloves, sleeves, maps and finger poses; gameplay owns trajectories, IK,
healing and events. Preserve the per-arm control count and the immutable surface IDs that
select detail and injury layers.

Build arms before the bandage (arms replace the scene):

```sh
blender -b --python-exit-code 1 --python tools/blender/player_arms/build.py
blender -b --python-exit-code 1 --python tools/blender/player_arms/bandage.py
bun build/models.ts arms
```

The native export stays in `.cache/blender/player/arms/arms.glb`; the gltfpack cook writes
the KTX2 runtime `public/models/player/arms.glb`. Keep every surface's maps the same size:
the runtime stacks them into one texture array per map.

Only `pose-reference.json` and the generated `src/weapons/` pose and bandage-path files are
committed. Keep the bandage's support joints, helix timing, clearance and cancellation.
