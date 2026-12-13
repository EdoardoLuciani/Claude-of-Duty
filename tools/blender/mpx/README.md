# SIG MPX

8-inch MPX with deployed removable irons and a thread protector. Human acceptance pending. [Shared workflow](../README.md).

```sh
bun tools/build-assets.ts   # rebuild and stamp if stale
blender -b .cache/blender/weapons/sig-mpx/mpx.blend --python-exit-code 1 \
  --python tools/blender/mpx/check.py
bun tools/blender/mpx/hand-reference.ts   # refit hands, only on purpose
bun tools/capture.ts --weapon=smg --rail=laser --muzzle=suppressor --shot=weapon --out=/tmp/mpx.png
```

Scratch review: `build.py -- --output DIR`, then `bun build/models.ts mpx DIR`.

| Slot     | Datum                               | Notes                                             |
| -------- | ----------------------------------- | ------------------------------------------------- |
| Optic    | `MOUNT_optic`                       | PM II needs folded irons (`IRON_sights_removed`)  |
| Muzzle   | `MOUNT_muzzle`                      | SRD762Ti via the `MUZZLE_device_removed` sleeve   |
| Rail     | `MOUNT_rail`, upper-right chamfer   | Canted, but the laser still points along the bore |
| Foregrip | `MOUNT_foregrip`, underside adapter | Grips use different grooves                       |

**Approved limit:** evaluated-bevel UVs can differ by one float ulp between builds, so GLBs
are not byte-repeatable. Don't round or repack UVs to hide it.

Reference: [2019 SIG defense catalog p. 23][catalog] (MPX 8″ SBR). The game's deployed irons,
thread protector and side rail differ from the photo on purpose.

[catalog]: https://www.sigsauer.com/pub/media/sigsauer/resources/2019_DEFENSE_CATLOG_web.pdf#page=25
