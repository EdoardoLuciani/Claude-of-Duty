# M67 grenade

Original rigid game art, not a functional model: no animated parts, sockets or arm inputs.
`build.py` owns shape and UVs; `finish.py` owns the seeded atlas (markings are artwork).

```sh
review=$(mktemp -d)
blender -b -t 2 --python-exit-code 1 --python tools/blender/m67/build.py -- --output "$review"
blender -b "$review/m67.blend" -t 2 --python-exit-code 1 --python tools/blender/m67/check.py
bun build/models.ts m67 "$review"
```

`MESH_grenade` is one opaque unit-scale primitive with its origin at the body centre, top
+Y and spoon −X. Held, player-thrown and AI grenades borrow one geometry and material;
weapons owns the asset. `check.py` enforces the triangle budget. Review with the `grenade*`
capture shots.
