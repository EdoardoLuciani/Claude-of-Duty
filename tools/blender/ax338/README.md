# Accuracy International AX338

Early solid-carrier AX338 with factory brake and removable rail irons. Original art; human
sign-off pending. Sources: `build.py`, `actions.py`, `export.py`, `finishes.py`. Hand
calibration and review arms are read-only. [Shared workflow](../README.md).

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/ax338/build.py   # --output DIR for scratch
blender -b -t 2 .cache/blender/weapons/ax338/ax338.blend --python-exit-code 1 \
  --python tools/blender/ax338/check.py
bun build/models.ts ax338
```

Build the standalone optics first (normal `bun run build` does). Preserve bolt motion, clip
timings, events, STEP visibility and the unsimplified cook.

| Datum            | Contract                                                         |
| ---------------- | ---------------------------------------------------------------- |
| `SOCKET_sight`   | Rear aperture centre, aligned with the front post                |
| `MOUNT_optic`    | Top-rail tooth contact plane                                     |
| `MOUNT_muzzle`   | Barrel-crown seat for the [.338 can](../suppressor338/README.md) |
| `MOUNT_rail`     | Right-side adapter ahead of the support hand; local +Y inward    |
| `MOUNT_foregrip` | Fixed underside adapter, part of the base forend                 |

`IRON_sights` is one removable assembly; any optic hides it. `MUZZLE_device` holds the
brake and lock nut, which the can replaces with `MUZZLE_device_removed`. `check.py` (and
`muzzle.py`) check optic seating, iron clearance, hands and the can across all clips.

**Known failure:** full right-hand contact acceptance still fails against the grip
allowance. Reproduce with:

```sh
blender -b -t 2 .cache/blender/weapons/ax338/ax338.blend --python-exit-code 1 \
  --python tools/blender/ax338/contact.py -- --side right --out /tmp/ax338-right.json
```
