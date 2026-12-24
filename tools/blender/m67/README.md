# M67 grenade

Original rigid game art, not a functional model: no animations, sockets or arm inputs.
`build.py` owns the shape, finishes and markings, authored in real millimetres and baked with
[`prop_kit`](../prop_kit/README.md). `SCALE` enlarges the export to read on the ground; the
viewmodel scales the held one back.

```sh
review=$(mktemp -d)
blender -b -t 2 --python-exit-code 1 --python tools/blender/m67/build.py -- --output "$review"
blender -b "$review/m67.blend" -t 2 --python-exit-code 1 --python tools/blender/m67/check.py
bun build/models.ts m67 "$review"
```

`MESH_grenade` and `MESH_pin` are opaque unit-scale primitives sharing one material and one
origin at the body centre, top +Y and spoon −X. The pin seats opposite the spoon and its ring
lies in the plane the left index hooks (`GRENADE_HOLD` in the viewmodel), so moving it means
solving that wrist again. Held, player-thrown and AI grenades borrow the body; only the held
one and the market preview have a pin, and the left hand carries the held one off on the cook.
Weapons owns the asset.
`check.py` enforces the triangle budget. Review with the `grenade*` capture shots.
