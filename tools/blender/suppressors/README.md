# Suppressors

One recipe per can, named by cook id and sharing `../can.py`. Original game art; never scale
one can for another calibre. The player always buys one `suppressor`, and each weapon picks
its model with `fits.muzzle.suppressor.model`.

| Recipe             | Weapons                                                            | Fit check         |
| ------------------ | ------------------------------------------------------------------ | ----------------- |
| `srd762ti.py`      | M4, MCX, MPX and EVOLYS (the M4 and MPX through authored adapters) | Each `check.py`   |
| `suppressor9mm.py` | P320                                                               | `p320/check.py`   |
| `suppressor338.py` | AX338                                                              | `ax338/muzzle.py` |
| `suppressor12g.py` | M590                                                               | `m590/check.py`   |

`SOCKET_mount` is the rear seating plane at the origin (the 9mm booster's piston) and
`SOCKET_muzzle` the endcap exit, in metres with unit scale. Each build ray-tests a clear bore.
On the weapon, `MUZZLE_device` holds the removable base device and optional
`MUZZLE_device_removed` the adapter shown with the can fitted. The M590's adapter pieces
stay visible (`removableMuzzleDevice` unset).

The 12-gauge can deliberately blocks the low iron sightline; players use an optic. Its bore
clears a pellet cone wider than runtime spread.

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/suppressors/suppressor338.py
bun build/models.ts suppressor338
bun tools/capture.ts --weapon=sniper --optic=scope --rail=laser --muzzle=suppressor \
  --shot=weapon --out=/tmp/ax338-suppressed.png
```
