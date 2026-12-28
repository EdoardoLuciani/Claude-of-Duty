# Blender asset authoring

Python is the source of truth; blends, GLBs, maps and manifests are products in ignored
`.cache/blender/<family>/<asset>/`, never fallback inputs or hand-edited. Models are original game art, not
manufacturer CAD; photos are review references, never textures.
Imports must not build objects or reset scenes. Start with the
[asset editing map](../../docs/assets.md); each recipe README owns its contract and
commands.

Use **Blender 5.3.1** and its bundled glTF exporter; keep recipes compatible with its
Python 3.13.

## Scene-linear finishes

Base color is diffuse reflectance on dielectrics and normal-incidence Fresnel (`F0`) on
bare conductors. Keep tints and vertex colors linear and encode them before writing sRGB
byte images; packed data maps are not sRGB. Anodizing, paint, ceramic and conversion
coatings are dielectric proxies; only bare metal and real wear get metallic `1`. Model
matte metal with roughness, not darker `F0`. The game halves dielectric reflection on guns, attachments
and held props (`src/weapons/asset-material.ts`), so judge their colors in game.

`reflectance.py` derives metal `F0` from measured complex IOR integrated against D65 and
CIE 1931. Reference sources:
[dark dielectrics](https://docs.unity3d.com/2019.3/Documentation/uploads/ExpertGuides/Dark_Dielectric_Materials.pdf),
[black materials](https://instrumentation.tamu.edu/reflectance-black/),
[SLUM](https://zenodo.org/records/4263842),
[steel](https://dcc.ligo.org/public/0028/T890018/000/T890018-00.pdf),
[stainless](https://thermomat.ehu.eus/ekhi/publication/29/),
[aluminum](https://refractiveindex.info/?shelf=main&book=Al&page=Rakic),
[brass](https://refractiveindex.info/?shelf=other&book=Cu-Zn&page=Querry-Cu70Zn30),
[copper](https://refractiveindex.info/?shelf=main&book=Cu&page=Johnson),
[camouflage fabric](https://quicksearch.dla.mil/Transient/E7E6AC67201E4E5283510FBB58F4F498.pdf#page=10),
[dyed cotton](https://doi.org/10.1177/00037028241258111),
[linen](https://doi.org/10.5755/j01.ms.21.1.5348),
[skin](https://doi.org/10.6028/jres.122.026).

## Common Picatinny interface

`picatinny.py` owns the MIL-STD-1913 profile and pitch for every rail and clamp; never scale
it or add runtime seating offsets. A mount origin is a groove centre. Each attachment's
`SOCKET_mount` (an optic's `MOUNT_base`) seats on the weapon's `MOUNT_<slot>`, shifted only
by whole grooves from
[`src/weapons/authored/rail-slots.json`](../../src/weapons/authored/rail-slots.json).
How an attachment sits in its groove belongs in its own `SOCKET_mount`. Rail accessories
hang below their mount: local +Y points into the seat. After building
assets, check real rails and clamps with:

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/check_picatinny.py
```

Fit checks sample finite poses; they don't replace in-engine review.

## Glove contact

`contact.py` measures how deep a gun's posed gloves sink into it through every clip, and fails past
1 mm. Run it on any weapon's `.blend`, once per hand, after changing a grip or anything it touches:

```sh
blender -b -t 2 .cache/blender/weapons/ax338/ax338.blend --python-exit-code 1 \
  --python tools/blender/contact.py -- --side right --out /tmp/contact.json
```

## Rebuild discipline

- Publish canonical products with `bun tools/build-assets.ts`: it rebuilds only stale steps
  (including missing `.blend` files) and records their hashes. Call `build.py` and
  `build/models.ts` directly only for `--output` scratch builds; a hand-built canonical
  product is rebuilt again on the next run. `--quick` only lowers preview quality.
- Weapon exports sample actions on a 120 Hz lattice (`sampled_actions.py`). Preserve each
  weapon's clips, events, sockets, STEP visibility, explicit TRS resets and ammo accounting.
- `world_props` and `world_architecture` also feed the world export, which runs Blender
  itself when either recipe changes.
- Review arms (`review_hands.py`) and hand calibration are read-only inputs. Wrap glTF
  export in `without_review_hands()`. Refit calibration only on purpose.
- Build detailed small props with [`prop_kit/`](prop_kit/README.md) and weapons with
  [`weapon_kit/`](weapon_kit/README.md).
- Wire a color/ORM/normal set on one UV layer with `texture_maps.map_textures`.
- Bake a dense sculpt with per-vertex colour through `project.py`, not Cycles.
- Bake occlusion into the packed map's red channel. Except for the player arms, export no glTF
  physical extensions: `src/core/packed-surface.ts` replaces the material with a standard one.
- `tools/build-assets.ts` follows each build script's `tools/blender` imports into its
  cache inputs; shared helpers need no registration. Python files a build never imports,
  such as checks, don't rebuild it.
- Export stock native Actions. No exporter hooks, GLB repair, runtime material
  compensation or saved-file fallback. Never disable color management.
- Compare fresh builds structurally (geometry, UVs, materials, nodes, animation); asset
  builds are not byte-deterministic.
- Check exports with `glb.py`: `check_clips` for weapon clips, `summary` for manifest counts.
  Its `measure` writes each gun's bore height, hands and mounts to the manifest, where
  `src/weapons/defs.ts` reads them.
- Export success is not visual acceptance. Commit the recipe with its regenerated weapon
  manifest.
- Per-step timings and logs go to `.cache/assets/<id>.log`. To profile a build, run it
  under `cProfile` via `blender -b --python-expr`.
