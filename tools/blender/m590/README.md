# Mossberg 590A1 Tactical (provisional)

18.5-inch barrel, 6+1, ghost rings, tri-rail forend. A runtime prototype; fidelity and final
acceptance are not yet approved. Published factory dimensions take precedence over photos.
[Shared workflow](../README.md).

```sh
blender -b -t 2 --python-exit-code 1 --python tools/blender/m590/build.py   # --output DIR for scratch
blender -b -t 2 .cache/blender/weapons/m590/m590.blend --python-exit-code 1 \
  --python tools/blender/m590/check.py
bun build/models.ts m590
```

Sources: `build.py` (geometry, maps), `actions.py`/`export_actions.py` (clips, 120 Hz STEP
export), `skin.py` (mechanical skin), `finishes.py`. The insertion shell stays independent
and unskinned. Manifest sockets, events and contact windows are the authority. Preserve one
mixer, pump-owned ejection, shell visibility and 6+1 accounting. Firing-arm skins must not
cross the stock, receiver or trigger guard.

The receiver carries an
[AIMPRO-style rail](https://jerkingthetrigger.com/2013/10/29/aimpro-tactical-ghost-ring-rail/)
with an integrated ghost ring and a scout extension. Irons are fixed (`removableIrons`
unset), so optics must clear them.

| Datum          | Ownership                                         |
| -------------- | ------------------------------------------------- |
| `MOUNT_optic`  | Receiver, extended top rail                       |
| `MOUNT_muzzle` | Permanent 12g adapter's forward face              |
| `MOUNT_rail`   | Fixed magazine-tube clamp rail, ahead of the pump |

The open-bore adapter is permanent seating hardware, not a suppressor; `DATUM_barrel_crown`
keeps the factory crown. The `suppressor` fit mounts the
[12g can](../suppressor12g/README.md), which intentionally blocks the irons. `check.py` and
`muzzle.py` sweep hands, mechanisms, optics, laser and can through every clip. Rails follow
the [shared Picatinny profile](../README.md#common-picatinny-interface) and the
[laser contract](../tor_mini/README.md#weapon-mounting).
