# P320 Full-Size

Nitron Full-Size with fixed SIGLITE irons and a flush magazine. Original art, not a
replica. No optic fits (no `MOUNT_optic` or `fits.optic`). [Shared workflow](../README.md).

```sh
blender -b -t 8 --python-exit-code 1 --python tools/blender/p320/build.py   # --output DIR --render --quick
blender -b -t 8 .cache/blender/weapons/p320-full-size/p320-full-size.blend \
  --python-exit-code 1 --python tools/blender/p320/check.py
bun build/models.ts p320
```

Sources: `build.py` (geometry, materials), `surfaces.py` (bake surfaces, UVs), `skin.py`
(rigid bones), `actions.py`/`export.py` (clips, sampled export). One material and UV layout
covers the skin and both muzzle states. The cook is lossy; check lettering, highlights and
reloads before simplifying further. Preserve STEP magazines, sockets, events, hand contacts
and runtime slide overrides.

References: [SIG catalog](https://www.sigsauer.com/media/sigsauer/resources/SOF_P320_Section.pdf#page=5),
[2017 catalog p. 25](https://luxuscap.com/wp-content/uploads/2025/12/2017-SIG-Sauer-Catalog.pdf#page=26);
inspect motion references the [CS2 Glock-18](https://www.youtube.com/watch?v=-7spynqkYTk&t=2s).

| Datum          | Owner                                          |
| -------------- | ---------------------------------------------- |
| `MOUNT_muzzle` | Tilting barrel (not the slide)                 |
| `MOUNT_rail`   | Frame; local +Y points into the underside seat |

The TOR Mini and TLR seat on the frame rail and never follow the slide
([laser contract](../tor_mini/README.md#weapon-mounting)).

## Compact 9mm suppressor

The `suppressor` fit mounts the [`suppressor9mm` can](../suppressor9mm/README.md) on the
barrel. `MUZZLE_device` holds the stock crown and `MUZZLE_device_removed` the cosmetic
threaded extension. Don't decimate the thread. At rest the can stays below the SIGLITE aim
ray, so ADS needs no raised sights. `check.py` runs the laser and `suppressor.py` sweeps
across every clip; build the can and laser first.
