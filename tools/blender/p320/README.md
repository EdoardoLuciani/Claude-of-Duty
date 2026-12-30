# P320 Full-Size

Nitron Full-Size with fixed SIGLITE irons and a flush magazine. No optic fits (no `MOUNT_optic` or `fits.optic`). [Shared workflow](../README.md).

```sh
bun tools/build-assets.ts   # rebuild and stamp if stale
blender -b .cache/blender/weapons/p320-full-size/p320-full-size.blend --python-exit-code 1 \
  --python tools/blender/p320/check.py
bun tools/blender/p320/hand-reference.ts   # refit hands, only on purpose
```

Scratch review: `build.py -- --output DIR` (add `--quick` for a coarse bake), then `bun build/models.ts p320 DIR`.

`geometry.py` holds the silhouette and everything that moves; lettering, pins, ribs and the grip
texture in `finishes.py` exist only in the [baked atlas](../weapon_kit/README.md). The tritium vials
are the only emissive texels. The saved scene keeps the named parts in `P320 | authored components`,
which the checks measure; joined copies of them form the exported `P320_surface` skin.

References: [SIG catalog](https://www.sigsauer.com/media/sigsauer/resources/SOF_P320_Section.pdf#page=5),
[2017 catalog p. 25](https://luxuscap.com/wp-content/uploads/2025/12/2017-SIG-Sauer-Catalog.pdf#page=26);
close-ups of the [muzzle and controls](https://athlonoutdoors.com/article/gun-review-sig-sauers-striker-fired-p320-9mm/),
[sights and slide](https://www.indianagunowners.com/threads/sig-sauer-p320-review-and-range-report-warning-lots-of-images.350889/),
[profiles](https://personaldefenseworld.com/2014/12/massad-ayoob-tests-sig-sauer-p320-9mm) and [frame](https://reloadyourgear.com/sig-sauer-p320/);
inspect motion references the [CS2 Glock-18](https://www.youtube.com/watch?v=-7spynqkYTk&t=2s).

| Datum          | Owner                                          |
| -------------- | ---------------------------------------------- |
| `MOUNT_muzzle` | Tilting barrel (not the slide)                 |
| `MOUNT_rail`   | Frame; local +Y points into the underside seat |

The TOR Mini and TLR seat on the frame rail and never follow the slide
([laser contract](../attachments/README.md#mounting)).

## Compact 9mm suppressor

The `suppressor` fit mounts the [`suppressor9mm` can](../attachments/README.md) on the
barrel. `MUZZLE_device` holds the stock crown and `MUZZLE_device_removed` the cosmetic
threaded extension. Don't decimate the thread. At rest the can stays below the SIGLITE aim
ray, so ADS needs no raised sights. `check.py` runs the laser and `suppressor.py` sweeps
across every clip.
