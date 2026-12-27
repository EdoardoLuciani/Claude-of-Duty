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

Sources: `geometry.py` (every shape, in millimetres on the bore), `build.py` (finishes, bake detail, belt), `actions.py` (clips, hands, events),
`export.py` (120 Hz lattice, STEP resets).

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
- Both reloads swap the pouch with its belt attached: the old belt slides out behind its pouch, and
  the hand lifts the fresh one into the tray. Whatever a hand carries, it follows every frame.
- The right hand racks the right-side handle while the left holds the gun up. It hooks the knob
  from outboard and below: a hand over the rail would pass through the optics.

References: [FN America's side and three-quarter renders](https://fnamerica.com/products/machine-guns/fn-evolys-7-62/)
(all datums, at one uniform scale), [FN's 7.62 studio photo and bench photos](https://sadefensejournal.com/visiting-fnh-u-k-and-getting-hands-on-with-the-ultralight-evolys-machine-gun/),
[7.62 with its pouch](https://www.thefirearmblog.com/blog/2021/09/21/first-look-fn-evolys/).
