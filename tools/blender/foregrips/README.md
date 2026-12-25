# Foregrips (DD Vertical, AFG-2)

Original exterior props for all six long guns; the P320 has no support-hand seat. Each
build is one mesh primitive with one opaque material and vertex-color tints. `SOCKET_mount`
is the groove-centre rail datum.

```sh
review=/absolute/path/to/review
for asset in afg2 dd_vertical; do
  blender -b -t 4 --python-exit-code 1 --python tools/blender/foregrips/build.py -- \
    "$asset" --output "$review/$asset"
  blender -b -t 4 "$review/$asset/$asset.blend" --python-exit-code 1 \
    --python tools/blender/foregrips/render.py -- --output "$review/$asset/renders"
done
```

References: AFG-2 (MAG414-BLK, raised insert): [Magpul][magpul], [Talos][talos],
[RepMart][repmart], [comparison][comparison]. DD Vertical (21-067-05028-006): [Daniel
Defense][dd], [POWAIR6][powair], [unboxing][video].

## Weapon fit review

Fit data lives in [`src/weapons/authored/foregrips/`](../../../src/weapons/authored/foregrips/)
and is shared with `src/weapons/foregrip-fit.ts`: `fit-review.json` holds wrist seats, hand
poses and clips; `transitions.json` holds per-grip release, return and reseat times. Rail
slots come from [`rail-slots.json`](../../../src/weapons/authored/rail-slots.json). Reloads
keep the original contact beats; the M590 grip follows the moving forend.

`fit_review.py` poses both grips' arms as the game does and samples every clip once. It checks
rail contact, accessories, emitter rays, both arms and the mechanisms, and requires each clip to
have one hold or transition per grip. It takes about a minute per gun; `--renders` adds captures of the held grips:

```sh
for model in m4:m4a1-block-ii/m4a1-block-ii m590:m590/m590 evolys:fn-evolys-762/fn-evolys-762 \
             mcx:mcx-virtus/mcx-virtus mpx:sig-mpx/mpx ax338:ax338/ax338; do
  blender -b -t 4 ".cache/blender/weapons/${model#*:}.blend" --python-exit-code 1 \
    --python tools/blender/foregrips/fit_review.py -- "${model%%:*}" \
    --renders ".cache/foregrip-review/${model%%:*}"
done
bun tools/capture.ts --weapon=shotgun --foregrip=afg2 --clip=pump --at=0.16 --out=/tmp/m590-grip.png
```

[magpul]: https://magpul.com/afg-2-angled-fore-grip.html
[talos]: https://www.talosdefense.com/parts-upgrades/grips-stocks/magpul-angled-fore-grip-gen-2-afg2
[repmart]: https://repmart.jp/upload/save_image/4_mpmag414blk_600.jpg
[comparison]: https://jerkingthetrigger.com/2014/11/21/magpul-afg-comparison-images/
[dd]: https://danieldefense.com/daniel-defense-vertical-foregrip.html
[powair]: https://www.powair6.com/en/foregrip/13425-daniel-defense-vertical-foregrip-black-picatinny.html
[video]: https://www.youtube.com/watch?v=OJ85sPgbQIU
