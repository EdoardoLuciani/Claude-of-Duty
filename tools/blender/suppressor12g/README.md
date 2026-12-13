# 12-gauge expansion suppressor

Original can for the M590 only (model `suppressor12g`), using `../can.py`; not a scaled
SRD762Ti. `SOCKET_mount` is the rear seating plane, `SOCKET_muzzle` the endcap exit. The
M590's adapter pieces stay visible (`removableMuzzleDevice` unset).

The can deliberately blocks the low iron sightline; players use an optic. The build
ray-tests a pellet cone wider than runtime spread, and `tools/blender/m590/muzzle.py` checks
the can against the weapon, hands and laser across all clips.

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/suppressor12g/build.py
bun build/models.ts suppressor12g
blender -b -t 2 .cache/blender/weapons/m590/m590.blend --python-exit-code 1 \
  --python tools/blender/m590/check.py
bun tools/capture.ts --weapon=shotgun --rail=laser --muzzle=suppressor --shot=ads \
  --out=/tmp/m590-can.png
```
