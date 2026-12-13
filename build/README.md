# Runtime model cooking

`build/models.ts` cooks native Blender exports into `.runtime.glb` files with gltfpack.
`bun run dev` and `bun run build` cook stale models through `tools/build-assets.ts`;
`bun run build:ci` skips them. Per-model settings live in `MODEL_COOKS` and
`GLTFPACK_FLAGS`.

Install native **gltfpack 1.3 with BasisU support** from the
[official release](https://github.com/zeux/meshoptimizer/releases/tag/v1.3), then:

```sh
GLTFPACK=/absolute/path/gltfpack bun build/models.ts p320
bun build/models.ts                     # all profiles
bun build/models.ts p320 /tmp/p320-review # cook a scratch export
```

To add a model, register it in `MODEL_COOKS`, point its loader at the runtime output, and
check its mechanics, materials, animation and visuals in engine. Simplification is opt-in
per model. Some weapon shaders decode finish data from UV channels, so ordinary glTF
viewers don't show their materials correctly.
