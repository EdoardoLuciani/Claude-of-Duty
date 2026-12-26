# M4A1 Block II

Starting rifle. [Shared workflow](../README.md).

```sh
bun tools/build-assets.ts   # rebuild and stamp if stale
blender -b .cache/blender/weapons/m4a1-block-ii/m4a1-block-ii.blend --python-exit-code 1 \
  --python tools/blender/m4/check.py
bun tools/blender/m4/hand-reference.ts   # refit hands, only on purpose
```

Scratch review: `build.py -- --output DIR`, then `bun build/models.ts m4 DIR`.

- Never simplify the precision irons in the cook.
- `IRON_sights` holds the stock irons; `IRON_sights_removed` the replacement collar shown
  with an optic.
- Foregrip fit review: [attachments](../attachments/README.md#weapon-fit-review).

References:
[Colt Block II parts](https://www.reddit.com/r/GunPorn/comments/eqzf90/m4a1_block_ii_fsp/),
[Daniel Defense SOCOM M4A1](https://danieldefense.com/socom-m4a1-fsp.html),
[Colt catalog p. 26](https://www.colt.com/wp-content/uploads/2024/09/24-COLT-2263-COLLATERAL-MLE_Catalog-web-FINAL.pdf#page=26).
Finish and markings: [Colt lower](https://charliescustomclones.com/colt-socom-m4a1-lower-receiver-property-of-us-govt-marked-with-uid-tag-complete-no-stock/),
RIS II in [FDE](https://mokasraifus.com/product/daniel-defense-m4a1-fsp-rail-interface-system-ris-ii-fde/) and
[on guns](https://spartanat.com/en/photo-file-daniel-defense-ris-ii-fur-m4a1),
[stock](https://modernwarriors.com/product/lmt-sopmod-stock-black),
[magazine](https://griffinarmament.com/product/usgi-d-h-industries-grey-30-round-5-56mm-magazine/),
[worn museum rifle](https://commons.wikimedia.org/wiki/File:M4A1_SOPMOD_Block_II.jpg).
Inspect motion references the CS2
[M4A4](https://www.youtube.com/watch?v=-7spynqkYTk&t=556s) and
[M4A1-S](https://www.youtube.com/watch?v=-7spynqkYTk&t=579s) viewmodels.
