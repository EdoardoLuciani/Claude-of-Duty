# Field supply ammo case

Original pressed-steel ammo can, open on its load of belts, magazines and cartons, built by
`build.py` with [`prop_kit`](../prop_kit/README.md). The amber recognition ring is runtime-owned, not part of the asset.

```sh
out=$(mktemp -d)
blender -b -t 2 --python-exit-code 1 --python tools/blender/ammo_pickup/build.py -- --output "$out"
bun build/models.ts ammo_pickup "$out"
blender -b "$out/ammo-pickup.blend" --python-exit-code 1 --python tools/blender/ammo_pickup/check.py
```

Runtime contract: one rigid `Ammo_Case` node with one opaque primitive, metres, +Y up,
latch side +Z, and its origin at the pickup datum (don't recentre). Weapons draws all
cases and rings as one instanced batch each. `check.py` enforces geometry limits.
