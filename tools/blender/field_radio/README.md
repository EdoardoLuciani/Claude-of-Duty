# FR-12 field radio

Held first-person prop, original game art, built by `build.py` alone with seeded atlases.
The housing exports as one draw and the LCD as a separate opaque mesh.

```sh
out=$(mktemp -d)
blender -b -t 2 --python-exit-code 1 --python tools/blender/field_radio/build.py -- --output "$out"
bun build/models.ts field_radio "$out"
blender -b "$out/field-radio.blend" -t 2 --python-exit-code 1 \
  --python tools/blender/field_radio/check.py -- "$out/field-radio.glb" "$out/field-radio.runtime.glb"
bun tools/capture.ts --shot=radio --out=.cache/radio.png
```

- `GRIP_radio`: grip datum, metres, +Y up the body, +Z toward the screen.
- `SCREEN_radio`: LCD mesh whose UV0 spans the aperture. `radio-mesh.ts` binds a canvas
  texture (`flipY = false`) to its emissive map; it is the radio's whole interface and
  redraws only on change.
- The viewmodel owns the model through stow, pause and restart. `check.py` enforces
  geometry limits; the cook keeps UVs (`-kv`) for the untextured screen.
