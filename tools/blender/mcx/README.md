# MCX VIRTUS (.300 BLK)

Gray 9-inch VIRTUS with irons, short M-LOK guard, three-prong muzzle device and fixed stock.
[Shared workflow](../README.md).

```sh
blender -b --python-exit-code 1 --python tools/blender/mcx/build.py   # -- --output DIR for scratch
blender -b .cache/blender/weapons/mcx-virtus/mcx-virtus.blend \
  --python-exit-code 1 --python tools/blender/mcx/check.py
bun build/models.ts mcx
bun tools/blender/mcx/hand-reference.ts   # refit hands, only on purpose
bun tools/capture.ts --weapon=mcx --rail=laser --shot=weapon --out=/tmp/mcx-laser.png
```

Sources: `build.py` (stages), `geometry.py` (irons, muzzle, mounts, sockets), `materials.py`,
`animations.py` (mechanism clips, events), `hands.py` (wrist, finger and equip actions),
`export.py`, `finishes.py` (pigment and scalar packing), `primitives.py` (shared with the
ACOG), `fits.py` (attachment clearance sweep), `studio.py`, `review_hands.py`.

- The source is +X forward, +Z up; the adapter rebases scene, skin and origin once on load.
- One opaque material: per-corner pigments, UV1 scalar tiles, UV0 detail maps.
- `IRON_sights` holds the deployed irons; `IRON_sights_removed` the folded leaves for
  optics (the PM II needs them folded).
- `MUZZLE_device` holds the three-prong device, hidden under the can. `MOUNT_rail` is a canted
  upper-right adapter; `MOUNT_foregrip` is a baked-in underside adapter.
- World magazine drops are unavailable because the adapter lacks `magazineBody`.

To review a clip in Blender's Python console:

```py
import sys; sys.path.insert(0, '/path/to/checkout/tools/blender')
from mcx.review_hands import select_review_clip; select_review_clip('Reload_Empty')
```

References: [SIG 2018 catalog p. 49](https://luxuscap.com/wp-content/uploads/2025/12/2018-SIG-SAUER-COMMERCIAL-CATALOG.pdf#page=51),
[product photo](https://images.eurooptic.com/images/products/sig-sauer/0/sig-sauer-mcx-virtus-sbr-9-rifle-rmcx-300b-9b-tap-sbr.jpg).
Register the side view on the rail teeth with a single uniform scale.
