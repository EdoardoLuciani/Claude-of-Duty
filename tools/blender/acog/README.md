# ACOG TA31F / TA51

Standalone optic built from an empty scene; shares primitive, material and UV recipes with
`mcx/`. Datums and fit rules follow the [attachment contract](../../../ARCHITECTURE.md#attachments).

```sh
blender -b --python-exit-code 1 --python tools/blender/acog/build.py
bun build/models.ts acog
```
