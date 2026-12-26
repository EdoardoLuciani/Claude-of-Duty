# Attachments

One recipe per attachment, named by its game id, on the shared `kit.py`: millimetres, +Y forward,
+Z up, origin at the mounting datum. Shapes, finishes and bakes come from
[`weapon_kit/`](../weapon_kit/README.md). Each build is one mesh with one opaque material and atlas;
only the EXPS3 and Railway add a transparent window, because the game draws their dot through it.
Magnified optics have opaque coated lenses.

```sh
blender -b --python-exit-code 1 --python tools/blender/attachments/acog.py   # -- --output DIR --quick
bun build/models.ts acog
bun tools/capture.ts --weapon=smg --optic=acog --shot=weapon --out=/tmp/acog.png
```

Everything is original game art; photos are only for review, never textures. The references:

| Recipe             | Product                                         | References                          |
| ------------------ | ----------------------------------------------- | ----------------------------------- |
| `acog.py`          | Trijicon ACOG 4x32 TA31F on a TA51              | [Side][acog1], [quarter][acog2]     |
| `exps3.py`         | EOTECH EXPS3-0                                  | [Review][exps1], [review][exps2]    |
| `railway.py`       | C-MORE Railway                                  | [Maker][rail1], [gallery][rail2]    |
| `scope.py`         | Schmidt & Bender 5-25x56 PM II, one-piece mount | [Gallery][pm1], [review][pm2]       |
| `laser.py`         | Steiner TOR Mini, green                         | [Maker][tor]                        |
| `tlr_rm1.py`       | Streamlight TLR RM 1 Laser-G                    | [Gallery][tlr]                      |
| `afg2.py`          | Magpul AFG-2                                    | [Gallery][afg1], [comparison][afg2] |
| `dd_vertical.py`   | Daniel Defense vertical foregrip                | [Gallery][dd]                       |
| `srd762ti.py`      | SIG SRD762Ti                                    | [Review][srd1], [photos][srd2]      |
| `suppressor338.py` | SIG SRD338Ti-QD                                 | [Article][s338]                     |
| `suppressor9mm.py` | Rugged Obsidian 9                               | [Review][s9]                        |
| `suppressor12g.py` | JK Armament 195 SGX 12-gauge                    | [Review][s12a], [article][s12b]     |
| `m4_72.py`         | Precision Armament M4-72                        | [Maker][m472]                       |

## Mounting

Optics seat on `MOUNT_base` and aim through `SOCKET_sight`; the rest seat on `SOCKET_mount` and emit
from `SOCKET_laser`, `SOCKET_flashlight` or `SOCKET_muzzle`. Rail parts follow the
[common Picatinny profile](../README.md#common-picatinny-interface).

- The laser and the light hang **below** their mount, so side mounts turn them outward. They share a
  seat on every weapon; each weapon's `check.py` sweeps both through `rail_modules.py`.
- Never scale one can for another calibre: `fits.muzzle.suppressor.model` picks each weapon's.
  `SOCKET_mount` is the rear seating plane (the 9 mm booster's piston), and each build ray-tests a
  clear bore. `MUZZLE_device` holds the removable base device and the optional
  `MUZZLE_device_removed` the adapter shown with a can fitted.
- `m4_72` mounts at unit scale on every host and hides removable stock muzzle hardware.
- Hand poses are fitted to the foregrips' gripping surfaces, so keep those in place.

## Weapon fit review

Fit data lives in [`src/weapons/authored/foregrips/`](../../../src/weapons/authored/foregrips/)
and is shared with `src/weapons/foregrip-fit.ts`: `fit-review.json` holds wrist seats, hand
poses and clips; `transitions.json` holds per-grip release, return and reseat times. Rail
slots come from [`rail-slots.json`](../../../src/weapons/authored/rail-slots.json). Reloads
keep the original contact beats; the M590 grip follows the moving forend.

`fit_foregrips.py` poses both grips' arms as the game does and samples every clip once. It checks
rail contact, accessories, emitter rays, both arms and the mechanisms, and requires each clip to
have one hold or transition per grip. `fit_brake.py` sweeps the M4-72. After building assets:

```sh
for model in m4:m4a1-block-ii/m4a1-block-ii m590:m590/m590 evolys:fn-evolys-762/fn-evolys-762 \
             mcx:mcx-virtus/mcx-virtus mpx:sig-mpx/mpx ax338:ax338/ax338; do
  blend=".cache/blender/weapons/${model#*:}.blend"
  blender -b -t 2 "$blend" --python-exit-code 1 --python tools/blender/attachments/fit_brake.py
  blender -b -t 4 "$blend" --python-exit-code 1 \
    --python tools/blender/attachments/fit_foregrips.py -- "${model%%:*}" \
    --renders ".cache/foregrip-review/${model%%:*}"
done
```

[acog1]: https://commons.wikimedia.org/wiki/File:2013_GAF_ACOG_1.jpg
[acog2]: https://commons.wikimedia.org/wiki/File:GAF_ACOG_2016_1.jpg
[exps1]: https://www.targettamers.com/field-test/eotech-exps3-0-review/
[exps2]: https://thereptilehouseblog.com/2018/04/22/eotech-exps3-0-review/
[rail1]: https://cmore.com/Item/RW
[rail2]: https://www.optics-trade.eu/en/c-more-railway-red-dot-sight.html
[pm1]: https://www.optics-trade.eu/us/schmidt-bender-5-25x56-pm-ii-lp.html
[pm2]: https://snipercentral.com/sb-pmii-5-25x56mm-full-review/
[tor]: https://store.steiner-optics.com/products/tor-mini
[tlr]: https://lapolicegear.com/st-tlrrm1laserg-green-laser-weaponlight.html
[afg1]: https://www.talosdefense.com/parts-upgrades/grips-stocks/magpul-angled-fore-grip-gen-2-afg2
[afg2]: https://jerkingthetrigger.com/2014/11/21/magpul-afg-comparison-images/
[dd]: https://saosupply.com/daniel-defense-vertical-foregrip-picatinny/
[srd1]: https://internationalsportsman.com/silencer-shop-authority-sig-srd762ti-review/
[srd2]: https://laststandonzombieisland.com/2016/07/18/a-look-inside-the-sig-srd762ti-30-caliber-suppressor/
[s338]: https://www.ammoland.com/2016/12/sig-srd338ti-qd-suppressor-338-lapua-magnum/
[s9]: https://blog.refactortactical.com/blog/rugged-obsidian-9-suppressor/
[s12a]: https://www.shootingnewsweekly.com/gun-nation/can-you-hear-me-now-jk-20ga-12ga-shotgun-suppressors-review/
[s12b]: https://www.recoilweb.com/aftershot-2023-jk-armament-12ga-silencer-178451.html
[m472]: https://precisionarmament.com/m4-72-severe-duty-compensator/
