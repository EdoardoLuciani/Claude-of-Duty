# AX338 .338 suppressor

Original can for the AX338 only (model `suppressor338`); not a scaled SRD762Ti.
`SOCKET_mount` is the rear seating plane, `SOCKET_muzzle` the endcap exit. Fitting it hides
the factory brake (`MUZZLE_device`) and shows the thread adapter (`MUZZLE_device_removed`).
`tools/blender/ax338/muzzle.py` checks the can against the weapon, hands and mounted optics.

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/suppressor338/build.py
bun build/models.ts suppressor338
blender -b -t 2 .cache/blender/weapons/ax338/ax338.blend --python-exit-code 1 \
  --python tools/blender/ax338/muzzle.py
bun tools/capture.ts --weapon=sniper --optic=scope --rail=laser --muzzle=suppressor \
  --shot=weapon --out=/tmp/ax338-suppressed.png
```
