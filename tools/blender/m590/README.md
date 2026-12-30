# Mossberg 590A1 Tactical

18.5-inch barrel, 6+1, ghost rings, tri-rail forend. A runtime prototype; fidelity and final
acceptance are not yet approved. Published factory dimensions take precedence over photos.
[Shared workflow](../README.md).

```sh
bun tools/build-assets.ts   # rebuild and stamp if stale
blender -b .cache/blender/weapons/m590/m590.blend --python-exit-code 1 \
  --python tools/blender/m590/check.py
bun tools/blender/m590/hand-reference.ts   # refit hands, only on purpose
```

Scratch review: `build.py -- --output DIR`, then `bun build/models.ts m590 DIR`.

Sources: `build.py` (geometry, finishes), `actions.py`/`export_actions.py` (clips, 120 Hz STEP
export), `skin.py` (mechanical skin). The insertion shell stays independent
and unskinned. Clip events and the calibration's contact windows are the authority. Preserve one
mixer, pump-owned ejection, shell visibility and 6+1 accounting. Firing-arm skins must not
cross the stock, receiver or trigger guard.

The receiver carries an
[AIMPRO-style rail](https://jerkingthetrigger.com/2013/10/29/aimpro-tactical-ghost-ring-rail/)
with an integrated ghost ring and a scout extension. Irons are fixed (`removableIrons`
unset), so optics must clear them. The five-round side saddle is fixed
dressing; `check.py` keeps the pump, both hands and optics clear of it.

| Datum          | Ownership                                         |
| -------------- | ------------------------------------------------- |
| `MOUNT_optic`  | Receiver, extended top rail                       |
| `MOUNT_muzzle` | Permanent 12g adapter's forward face              |
| `MOUNT_rail`   | Fixed magazine-tube clamp rail, ahead of the pump |

The open-bore adapter is permanent seating hardware, not a suppressor; `DATUM_barrel_crown`
keeps the factory crown. The `suppressor` fit mounts the
[12g can](../attachments/README.md), which stays under the iron sightline. `check.py` and
`muzzle.py` sweep hands, mechanisms, optics, laser and can through every clip. Rails follow
the [shared Picatinny profile](../README.md#common-picatinny-interface) and the
[laser contract](../attachments/README.md#mounting).

References: [Mossberg 2016 catalog, SKU 50774](https://resources.mossberg.com/hubfs/eBook_PDF/Mossberg-2016-NewProducts.pdf),
[factory dimensions](https://resources.mossberg.com/hubfs/press_releases/Mossberg-Introduces-7-Shot-Versions-of-590A1-and-590-PR-1-4-2016-FINAL.pdf),
[close-ups](https://www.breachbangclear.com/mossberg-590a1-review/).
