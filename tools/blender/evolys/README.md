# FN EVOLYS 7.62

Belt-fed LMG with removable rail irons. Original art; human sign-off pending.
[Shared workflow](../README.md).

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/evolys/build.py   # --output DIR --quick
blender -b .cache/blender/weapons/fn-evolys-762/fn-evolys-762.blend \
  --python-exit-code 1 --python tools/blender/evolys/check.py
bun build/models.ts evolys
bun tools/blender/evolys/hand-reference.ts   # refit hands, only on purpose
```

`check.py` needs fresh standalone optic blends (`bun tools/build-assets.ts --force`).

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
