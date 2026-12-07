# Player arms and bandage

Blender owns charcoal gloves, olive sleeves, maps and twelve finger poses.
Gameplay owns trajectories, IK, healing and events. Each arm owns its mirrored
geometry and skeleton; immutable surface IDs select detail/injury layers.
UV0 retains baked AO and UV1 microdetail. Preserve 28 controls per arm. Cloth,
suede and rubber colors are authored in linear reflectance, then encoded once in
the byte albedo maps. The bandage uses the same convention; AO, normal and
roughness maps remain linear data.

Rebuild from the repository root, arms before bandage (arms replace the scene):

```sh
blender -b --python-exit-code 1 --python tools/blender/player_arms/build.py
blender -b --python-exit-code 1 --python tools/blender/player_arms/bandage.py
```

The blend, manifest, pose references, runtime GLBs and generated hand-pose/bandage
paths are the maintained products. Bandaging makes three turns at 20–82%:
44 mm strip, 20 mm advance/turn, 60 mm travel and 24 mm overlap. Keep fixed support
joints, shared helix timing, clearance and gameplay cancellation.
Dev/build regenerate these when inputs change; only `pose-reference.json` and the
generated `src/weapons/` paths are committed. In-engine appearance still requires human review.
