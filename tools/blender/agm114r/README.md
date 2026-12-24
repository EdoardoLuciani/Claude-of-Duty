# AGM-114R missile

Original rigid game art, not a functional model: no animations or sockets, one closed exterior.
`build.py` owns shape and UVs; `finish.py` owns the atlas (markings are artwork).

```sh
review=$(mktemp -d)
blender -b -t 2 --python-exit-code 1 --python tools/blender/agm114r/build.py -- --output "$review"
blender -b "$review/agm114r.blend" -t 2 --python-exit-code 1 --python tools/blender/agm114r/check.py
bun build/models.ts agm114r "$review"
```

Modelled on the Hellfire II "Romeo". Length, body diameter and wing span follow Lockheed Martin's
product card; the remaining proportions are read from photographs. `MESH_missile` is one opaque
unit-scale primitive whose origin is the nose, leading along runtime +Z with the rail shoes on
+Y, so placing it at a point puts the seeker there. Weapons owns the asset and shows it in the
market; Radio flies a borrowed copy.
`check.py` enforces the dimensions and triangle budget. Review with the `strike` capture shot.
