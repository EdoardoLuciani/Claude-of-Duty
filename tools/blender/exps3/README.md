# EOTECH EXPS3-0

Holographic optic for every weapon except the P320. `build.py` owns geometry and export,
`bake.py` the atlas; references and rights are in `reference-review.json`.

```sh
blender -b -t 8 --python-exit-code 1 --python tools/blender/exps3/build.py -- \
  --output /tmp/exps3-review --render
bun build/models.ts exps3 /tmp/exps3-review
bun tools/capture.ts --weapon=rifle --optic=exps3 --shot=ads --out=/tmp/m4-exps3.png
```

`MOUNT_base`/`SOCKET_mount` mark the saddle contact and `SOCKET_sight` the optical centre.
The clamp channel is cut from the shared [Picatinny profile](../README.md#common-picatinny-interface).
Fits are sampled source-pose checks for game use; they don't certify real-world
installation. Glass is thin alpha. The ring/dot reticle is drawn at runtime from catalog data in
`src/weapons/attachment-rules.ts`, not baked into the mesh.
