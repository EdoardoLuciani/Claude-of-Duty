# Scope: PM II LP 5–25×56 / AI mount

Standalone scope and AI mount built from an empty scene with seeded surface maps. Parts stay
separate in the blend and join only at export; material names keep their `ax338_` prefix.
Datums and glass follow the [attachment contract](../../../ARCHITECTURE.md#attachments). The
reticle is a gameplay adaptation in `src/weapons/sniper-reticle.ts`, not a manufacturer
calibration.

```sh
blender -b -t 4 --python-exit-code 1 --python tools/blender/scope/build.py
bun build/models.ts scope
blender -b -t 4 .cache/blender/weapons/ax338/ax338.blend --python-exit-code 1 \
  --python tools/blender/ax338/check.py   # fit check
```
