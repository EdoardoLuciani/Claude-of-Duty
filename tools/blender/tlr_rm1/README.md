# Streamlight TLR RM 1 Laser-G (HPL)

Rail flashlight/laser combo. Geometry, procedural finishes and
[marking fonts](../marking_fonts/README.md) only; no downloaded meshes or textures. The
cable plug is hidden by default.

```sh
blender -b -t 8 --python-exit-code 1 --python tools/blender/tlr_rm1/build.py -- --render
blender -b -t 8 --python-exit-code 1 --python tools/blender/tlr_rm1/build.py -- --optimize --render
```

`--optimize` adds the runtime source: one opaque primitive with packed base color, normal
and roughness/metallic maps, with fine marks baked from the full source. `--output` sets a
scratch directory; `--quick` lowers render quality only.

Scale follows the
[fact sheet](https://www.streamlight.com/docs/default-source/fact-sheet/369.pdf?Status=Master)
(HPL dimensions), and the recipe checks its envelope before saving. Compare renders with
official photos
[02](https://www.streamlight.com/images/default-source/product-large-images/tlr-rm-1-laser-g-rail-mounted-lighting-system/tlr-rm-1-laser-g_02.jpg?Status=Master&sfvrsn=e89f01f3_43),
[03](https://www.streamlight.com/images/default-source/product-large-images/tlr-rm-1-laser-g-rail-mounted-lighting-system/tlr-rm-1-laser-g_03.jpg?Status=Master&sfvrsn=f29f01f3_47) and
[04](https://www.streamlight.com/images/default-source/product-large-images/tlr-rm-1-laser-g-rail-mounted-lighting-system/tlr-rm-1-laser-g_04.jpg?Status=Master&sfvrsn=c59f01f3_43).

Datums: `SOCKET_mount` at the groove centre under the saddle, plus `SOCKET_flashlight` and
`SOCKET_laser` at the optical exits. The combo shares the TOR Mini rail seat on every weapon
(see `src/weapons/authored/rail-slots.json`); each weapon's `check.py` sweeps it via
`tor_mini/mounts.py`. Market inspection never lights either emitter.
