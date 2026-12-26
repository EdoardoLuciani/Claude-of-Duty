# AGM-114R missile

Original rigid game art, not a functional model: no animations or sockets. `build.py` owns the shape,
finishes and markings, authored in real millimetres and baked with [`prop_kit`](../prop_kit/README.md).

```sh
review=$(mktemp -d)
blender -b -t 2 --python-exit-code 1 --python tools/blender/agm114r/build.py -- --output "$review"
blender -b "$review/agm114r.blend" -t 2 --python-exit-code 1 --python tools/blender/agm114r/check.py
bun build/models.ts agm114r "$review"
```

Modelled on the Hellfire II "Romeo". Length and diameter follow Lockheed Martin's
[product card](https://www.lockheedmartin.com/content/dam/lockheed-martin/mfc/pc/hellfire/23-05810-TM_AGMS-HELLFIRE-II-Product-Card-1.pdf),
whose cutaway and cover photo also set the stations of the bands, belly raceway, rail lugs, wings and
fins; surface details follow photographs of its siblings. The data plate's numbers are invented.

`MESH_missile` is one opaque unit-scale primitive whose origin is the nose, leading along runtime
+Z with the rail lugs on +Y, so placing it at a point puts the seeker there. The seeker behind the dome is
artwork on the dome itself, which keeps the glass opaque. Weapons owns the asset and shows it in the
market; Radio flies a borrowed copy.
`check.py` enforces the dimensions and triangle budget. Review with the `strike` capture shot.
