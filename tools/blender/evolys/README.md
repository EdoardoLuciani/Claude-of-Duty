# FN EVOLYS 7.62

Belt-fed LMG with removable rail irons. Human sign-off pending. Datums are photo-inferred, not manufacturer CAD;
regeneration overwrites manual blend edits.
[Shared workflow](../README.md).

```sh
bun tools/build-assets.ts   # rebuild and stamp if stale
blender -b .cache/blender/weapons/fn-evolys-762/fn-evolys-762.blend --python-exit-code 1 \
  --python tools/blender/evolys/check.py
bun tools/blender/evolys/hand-reference.ts   # refit hands, only on purpose
```

Scratch review: `build.py -- --output DIR`, then `bun build/models.ts evolys DIR`.

Sources: `build.py` (geometry, maps, belt, atlas), `actions.py` (clips, hands, events),
`export.py` (120 Hz lattice, STEP resets, static joins), `finish_atlas.py` (UV1 finish tiles;
normal detail on UV0).

- Rigid meshes for all controls; only the belt is skinned. Preserve belt pitch, spent-round
  masks and pouch STEP visibility.
- `IRON_sights` holds both irons; `SOCKET_sight` is the rear aperture centre. Any optic
  hides them.
- `MOUNT_optic` is the rearmost rail contact; optics seat whole grooves forward
  (`rail-slots.json`) to clear the charging hand.
- `MOUNT_muzzle` seats the shared SRD762Ti; `MUZZLE_device_removed` is the thread sleeve
  shown with it.
- `MOUNT_rail` (right side) takes the TOR Mini or TLR; `MOUNT_foregrip` (underside) takes
  either grip independently.

**Approved exception:** UVs are rounded to 1/16384 after atlas assignment, so some UV
triangles collapse. It doesn't relax geometry or contact checks.
