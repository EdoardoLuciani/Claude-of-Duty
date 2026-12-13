# Steiner TOR Mini laser

Original green laser module (no flashlight). References and known approximations:
[reference-review.json](reference-review.json). `build.py` owns the detailed source and the
optimized one-material target; `bake.py` owns the atlas (no baked lighting or AO).

```sh
blender -b -t 8 --python-exit-code 1 --python tools/blender/tor_mini/build.py -- \
  --output /tmp/tor-mini-review --render
blender -b /tmp/tor-mini-review/tor-mini.blend --python-exit-code 1 \
  --python tools/blender/tor_mini/check.py
bun build/models.ts tor_mini /tmp/tor-mini-review
```

The runtime cook is `public/models/attachments/laser.runtime.glb`. `check.py` enforces the
triangle budget and protects the aperture outline.

## Weapon mounting

The glTF faces −Z under `ATTACHMENT_tor_mini`. `SOCKET_mount` is the rail-bed datum at the
origin; `SOCKET_laser` sits just outside the aperture, emitting along local −Z. Weapons
render the beam and dot.

Every weapon enables it with `fits.rail.laser`, independently of optics; the TLR RM 1 shares
the same seat. The body hangs **below** its mount (local +Y points into the seat), so side
mounts turn it outward. Rails use the
[common Picatinny profile](../README.md#common-picatinny-interface).

| Weapon     | `MOUNT_rail` support                             |
| ---------- | ------------------------------------------------ |
| M4A1       | Right RIS II rail, clear of the support hand     |
| P320       | Frame (not slide), integral underside rail       |
| EVOLYS     | Right-side handguard adapter                     |
| M590       | Two fixed magazine-tube clamps ahead of the pump |
| AX338      | Fixed right adapter                              |
| MCX VIRTUS | Upper-right receiver adapter                     |
| SIG MPX    | Right adapter in the last M-LOK slot             |

Each weapon's `check.py` sweeps the module against hands and mechanisms. Diagnostics:

```sh
blender -b .cache/blender/weapons/m590/m590.blend --python-exit-code 1 \
  --python tools/blender/tor_mini/mounts.py -- m590
bun tools/capture.ts --weapon=smg --rail=laser --shot=weapon --out=/tmp/mpx-laser.png
```
