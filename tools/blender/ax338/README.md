# Accuracy International AX338

Early solid-carrier AX338 with factory brake and removable rail irons. Human sign-off pending. Sources: `build.py`, `actions.py`, `export.py`. Hand calibration and review arms are read-only inputs; never refit during ordinary
rebuilds. Datums are photo-inferred game art, not manufacturer CAD. [Shared workflow](../README.md).

```sh
bun tools/build-assets.ts   # rebuild and stamp if stale
blender -b .cache/blender/weapons/ax338/ax338.blend --python-exit-code 1 \
  --python tools/blender/ax338/check.py
```

Scratch review: `build.py -- --output DIR`, then `bun build/models.ts ax338 DIR`.

Keep the cook unsimplified.

| Datum            | Contract                                                         |
| ---------------- | ---------------------------------------------------------------- |
| `SOCKET_sight`   | Rear aperture centre, aligned with the front post                |
| `MOUNT_optic`    | Top-rail tooth contact plane                                     |
| `MOUNT_muzzle`   | Barrel-crown seat for the [.338 can](../suppressor338/README.md) |
| `MOUNT_rail`     | Right-side adapter ahead of the support hand; local +Y inward    |
| `MOUNT_foregrip` | Fixed underside adapter, part of the base forend                 |

`MUZZLE_device` holds the brake and lock nut. `check.py` (and
`muzzle.py`) check optic seating, iron clearance, hands and the can across all clips.

**Known failure:** full right-hand contact acceptance still fails against the grip
allowance. Reproduce with:

```sh
blender -b -t 2 .cache/blender/weapons/ax338/ax338.blend --python-exit-code 1 \
  --python tools/blender/ax338/contact.py -- --side right --out /tmp/ax338-right.json
```

Reference: [Accuracy International brochure](https://lembahsembilan.com.my/wp-content/uploads/2022/07/ACCURACY-INTERNATIONAL_AX338.pdf).
