# M4A1 Block II

Starting rifle. Original art, not a certified replica. [Shared workflow](../README.md).

```sh
blender -b --threads 2 --python-exit-code 1 --python tools/blender/m4/build.py -- --quick
blender -b .cache/blender/weapons/m4a1-block-ii/m4a1-block-ii.blend \
  --python-exit-code 1 --python tools/blender/m4/check.py
bun build/models.ts m4
bun tools/blender/m4/hand-reference.ts   # refit hands, only on purpose
```

Sources: `build.py` (stages), `geometry.py` (assemblies, sockets, atlas), `materials.py`,
`finishes.py`, `actions.py` (clips, hands, events), `animations.py` (sampling, resets),
`export.py`, `studio.py`.

- One material reads COLOR_0 tint, UV1 roughness/metalness and UV2 normal data. The cook
  uses `-noq -vc 16 -kv`; never simplify the precision irons.
- `IRON_sights` holds the stock irons; `IRON_sights_removed` the replacement collar shown
  with an optic.
- Motion uses the 120 Hz lattice with STEP visibility and explicit TRS resets.
- Foregrip fit review: [foregrips](../foregrips/README.md#weapon-fit-review).

References:
[Colt Block II parts](https://www.reddit.com/r/GunPorn/comments/eqzf90/m4a1_block_ii_fsp/),
[Daniel Defense SOCOM M4A1](https://danieldefense.com/socom-m4a1-fsp.html),
[Colt catalog p. 26](https://www.colt.com/wp-content/uploads/2024/09/24-COLT-2263-COLLATERAL-MLE_Catalog-web-FINAL.pdf#page=26).
Inspect motion references the CS2
[M4A4](https://www.youtube.com/watch?v=-7spynqkYTk&t=556s) and
[M4A1-S](https://www.youtube.com/watch?v=-7spynqkYTk&t=579s) viewmodels.
