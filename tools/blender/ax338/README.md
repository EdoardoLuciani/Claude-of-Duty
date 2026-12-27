# Accuracy International AX338

Early solid-carrier AX338 with factory brake and removable rail irons. Human sign-off pending. Datums are
photo-inferred, not manufacturer CAD; regeneration overwrites manual blend edits.
[Shared workflow](../README.md).

```sh
bun tools/build-assets.ts   # rebuild and stamp if stale
blender -b .cache/blender/weapons/ax338/ax338.blend --python-exit-code 1 \
  --python tools/blender/ax338/check.py
bun tools/blender/ax338/hand-reference.ts   # refit hands, only on purpose
```

Scratch review: `build.py -- --output DIR`, then `bun build/models.ts ax338 DIR`.

Sources: `geometry.py` (every shape, in millimetres), `build.py` (finishes, bake detail, mounts),
`actions.py` (clips, hands, events). `hand-reference.ts` reads the pistol grip from the built manifest
but holds its own copy of the other surfaces the hands touch, so change both when one of those moves.

| Datum            | Contract                                                       |
| ---------------- | -------------------------------------------------------------- |
| `SOCKET_sight`   | Rear aperture centre, aligned with the front post              |
| `MOUNT_optic`    | Top-rail tooth contact plane                                   |
| `MOUNT_muzzle`   | Barrel-crown seat for the [.338 can](../attachments/README.md) |
| `MOUNT_rail`     | Right-side adapter ahead of the support hand; local +Y inward  |
| `MOUNT_foregrip` | Fixed underside adapter, part of the base forend               |

`MUZZLE_device` holds the brake and its clamp. `check.py` (and
`muzzle.py`) check optic seating, iron clearance, hands and the can across all clips.

`contact.py` measures how deep the gloves sink into the rifle. The left hand stays within its 1 mm
allowance in every clip, and the right hand at rest, firing and inspecting.
**Known failure:** the right hand exceeds it on the bolt handle and while entering or leaving the
trigger guard. Reproduce with:

```sh
blender -b -t 2 .cache/blender/weapons/ax338/ax338.blend --python-exit-code 1 \
  --python tools/blender/ax338/contact.py -- --side right --out /tmp/ax338-right.json
```

References: [Accuracy International brochure](https://lembahsembilan.com.my/wp-content/uploads/2022/07/ACCURACY-INTERNATIONAL_AX338.pdf)
(side view, all datums), [RifleShooter's AICS-AX photos](https://rifleshooter.com/2013/12/accuracy-international-aics-ax-2-0-chassis-system-review-initial-thoughts/)
(grip, hinge, butt), [The Firearm Blog's AX338 photos](https://www.thefirearmblog.com/blog/2011/01/26/accuracy-international-ax338-and-ax-aics/),
[AXMC datasheet](https://modularrifle.com/wp-content/uploads/2017/02/Accuracy-International-AI-AXMC-Datasheet.pdf).
