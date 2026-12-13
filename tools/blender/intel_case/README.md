# Al-Maktaba MK-IV field terminal

Original two-shell instrument case for intel drops. `build.py` owns shape and pivot;
`atlas.py` owns the albedo and roughness/metalness atlases, including all labels and inks.

```sh
OUT="$(mktemp -d)"
blender -b -t 2 --python-exit-code 1 --python tools/blender/intel_case/build.py -- --output "$OUT"
bun build/models.ts intel_case "$OUT"
blender -b "$OUT/intel-case.blend" -t 2 --python-exit-code 1 \
  --python tools/blender/intel_case/check.py -- "$OUT/intel-case.glb" "$OUT/intel-case.runtime.glb"
```

The check samples the lid sweep for intersections and verifies nodes, material budget and
triangle limits. The cook uses meshopt and WebP atlases (no Basis worker).

| Node                      | Contract                                                               |
| ------------------------- | ---------------------------------------------------------------------- |
| `INTEL_CASE`              | Root, floor origin; gameplay owns yaw, position and pool visibility.   |
| `INTEL_HINGE`             | Rear pin axis, identity when closed; gameplay opens it about local −X. |
| `INTEL_BODY`, `INTEL_LID` | One shared opaque material, one draw each.                             |
| `INTEL_BEACON`            | Lid child; gameplay owns and pulses its HDR material.                  |
| `INTEL_LEDS`              | Body child, one batch; gameplay owns its color.                        |
| `INTEL_SPARK`             | Spark socket on the service header.                                    |

No bundled lights. Pool slots clone transforms, not buffers or materials. Keep the LED and
beacon batches out of shadow passes.
