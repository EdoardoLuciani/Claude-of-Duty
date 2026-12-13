# SIG MPX

8-inch MPX with deployed removable irons and a thread protector. Original art; human
acceptance pending. [Shared workflow](../README.md).

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/mpx/build.py   # --output DIR for scratch
blender -b -t 2 .cache/blender/weapons/sig-mpx/mpx.blend \
  --python-exit-code 1 --python tools/blender/mpx/check.py   # after bun tools/build-assets.ts
bun build/models.ts mpx
bun tools/blender/mpx/hand-reference.ts   # refit hands, only on purpose
bun tools/capture.ts --weapon=smg --rail=laser --muzzle=suppressor --shot=weapon --out=/tmp/mpx.png
```

Sources: `build.py` (geometry, maps, stages), `actions.py` (clips, hands, events),
`animations.py` (sampling, resets), `finishes.py`. The source is +X forward, +Z up; the
adapter converts it once on load. One opaque material uses corner colors and padded UV1
tiles. Keep original local frames (don't rebase to save draws), lockback, chamber
accounting and pooled ejection.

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
