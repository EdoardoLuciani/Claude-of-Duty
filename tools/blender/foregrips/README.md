# Foregrip exterior assets

These are original Blender game props, not functional parts or installation
resources. The DD Vertical is available in the Supply Market on the long guns.
The AFG-2 uses the same slot and also fits all six long guns.
`SOCKET_mount` sits on the groove-centre rail datum at the depth the crown
seats into the rail (+Y forward and +Z inward in Blender); it is not a functional
interface. The rail-facing surfaces are closed cosmetic approximations. The
vertical grip's bottom is a shallow exterior dish, not a storage compartment.

- **Magpul AFG-2, black (MAG414-BLK, raised insert):** use the [Magpul product
  gallery][magpul] for upper and installed obliques, the [Talos gallery][talos]
  for the bare raised-insert profile, [RepMart's side photo][repmart] for the
  visible slopes around the triangular opening, and the middle sample of the
  [Magpul comparison photographs][comparison] for the underside tread and shelf.
  Gallery feature 02 includes a flat-insert sample; its insert is not the
  reference for the raised nub. The rear raised-insert sample supports the
  contrasting polygonal center mark on the opposite face, not the whole
  face. The slope depth, narrow ends and remaining opposite-face details are
  photo-inferred.
- **Daniel Defense Vertical Foregrip, black Picatinny (21-067-05028-006):** the
  [manufacturer's profile][dd] and the two [POWAIR6 obliques][powair] show the
  flared shoulder, tapered overmold, narrow flute runs and scalloped cap.
  The [third-party unboxing][video] connects the SKU label (0:12) to the same
  unit's partly obscured narrow face (0:40.5), cap lip (0:42.5) and top exterior
  (0:57.5). The shoulder mark and directional tread are hand-modeled, not
  image textures. The base dish and closed crown approximate appearance only.

Reproduce from the repository root with the stock Blender version:

```sh
review=/absolute/path/to/review
for asset in afg2 dd_vertical; do
  blender -b -t 4 --python-exit-code 1 --python tools/blender/foregrips/build.py -- \
    "$asset" --output "$review/$asset"
  blender -b -t 4 "$review/$asset/$asset.blend" --python-exit-code 1 \
    --python tools/blender/foregrips/render.py -- --output "$review/$asset/renders"
done
```

Each bake produces an editable `.blend` and a standalone `.glb` with one mesh
primitive and one opaque material. Vertex colors distinguish the finish tints
without extra primitives or textures. Neither prop includes skinning or
animation. The review cameras render isolated side, oblique, underside and end
views without changing the saved scene.

## Weapon fit review

The fit data lives in [`src/weapons/authored/foregrips/`](../../../src/weapons/authored/foregrips/),
shared with the game's `src/weapons/foregrip-fit.ts`, which rejects out-of-order
release timings at load. `fit-review.json` holds cosmetic wrist seats, left-hand poses
and held clips. `transitions.json`, keyed by grip, defines the release, stock-path
handoff, return and reseat times in authored clip seconds. Rail slots come from the
shared [`rail-slots.json`](../../../src/weapons/authored/rail-slots.json). Reloads
keep the original magazine, shell and control contact beats. Inspection keeps
the support hand seated with the angled grip.

`fit_review.py` checks rail contact, catalog accessories and the module emitter rays.
Both grips are checked with the TOR Mini and the TLR RM 1.
It sweeps the deformed support arm, firing arm and moving parts through the
reviewed motion. During unchanged stock contact beats the left hand may touch
the original weapon, but it still has to clear the added grip and accessories.
All supported weapons seat on their authored `MOUNT_foregrip`. The M590 mount
and wrist follow the moving forend. For the DD Vertical, MCX, MPX and AX338
inherit the M4A1 finger wrap through `poseFrom` with their own wrist positions.

All enabled pairs are checked through draw, holster, both reloads and inspect.
The table lists the other checked clips and where the AFG-2 cannot be seated.

| Game model | DD Vertical Blender fit                     | AFG-2 Blender fit                                          |
| ---------- | ------------------------------------------- | ---------------------------------------------------------- |
| M4A1       | Idle and firing                             | Idle and firing                                            |
| M590       | Idle and full pump stroke                   | Idle and full pump stroke                                  |
| EVOLYS     | Idle and firing, with side module clearance | Idle and firing, with side module clearance                |
| MCX Virtus | Idle and firing                             | Idle and firing on extended underside adapter              |
| SIG MPX    | Idle and firing                             | Idle and firing on extended underside adapter              |
| AX338      | Idle, firing, and bolt cycle                | Idle, firing, and bolt cycle on extended underside adapter |
| P320       | No support-hand seat                        | No support-hand seat                                       |

After running `bun tools/build-assets.ts`, run:

```sh
for model in m4:m4a1-block-ii/m4a1-block-ii m590:m590/m590 evolys:fn-evolys-762/fn-evolys-762 \
             mcx:mcx-virtus/mcx-virtus mpx:sig-mpx/mpx ax338:ax338/ax338; do
  weapon=${model%%:*}
  asset=${model#*:}
  blender -b -t 4 ".cache/blender/weapons/$asset.blend" \
    --python-exit-code 1 --python tools/blender/foregrips/fit_review.py \
    -- "$weapon" --renders ".cache/foregrip-review/$weapon"
done
```

For the native WebGPU preview, use `rifle`, `shotgun`, `lmg`, `mcx`, `smg` or
`sniper` with `--foregrip=afg2`:

```sh
bun tools/capture.ts --weapon=shotgun --foregrip=afg2 --clip=pump --at=0.16 --out=/tmp/m590-grip.png
```

The capture command equips the same build that the market preview and normal
weapon lifecycle use. The foregrip’s **None** option keeps the stock support-hand motion.

[magpul]: https://magpul.com/afg-2-angled-fore-grip.html
[talos]: https://www.talosdefense.com/parts-upgrades/grips-stocks/magpul-angled-fore-grip-gen-2-afg2
[repmart]: https://repmart.jp/upload/save_image/4_mpmag414blk_600.jpg
[comparison]: https://jerkingthetrigger.com/2014/11/21/magpul-afg-comparison-images/
[dd]: https://danieldefense.com/daniel-defense-vertical-foregrip.html
[powair]: https://www.powair6.com/en/foregrip/13425-daniel-defense-vertical-foregrip-black-picatinny.html
[video]: https://www.youtube.com/watch?v=OJ85sPgbQIU
