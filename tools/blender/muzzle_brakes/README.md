# M4-72 Brake

Matte-stainless game prop modelled from the
[Precision Armament gallery](https://precisionarmament.com/m4-72-severe-duty-compensator/);
not a functional replica, and no photos are used as textures. Every verified host mounts the
same mesh at unit scale. It hides removable stock muzzle hardware; the M-590 keeps its
permanent front assembly. `SOCKET_mount` seats on `MOUNT_muzzle`; `SOCKET_muzzle` is the
shot origin.

Check the fit on every host after building assets:

```sh
bun tools/build-assets.ts && for asset in m4a1-block-ii/m4a1-block-ii mcx-virtus/mcx-virtus \
  fn-evolys-762/fn-evolys-762 ax338/ax338 sig-mpx/mpx m590/m590; do
  blender -b ".cache/blender/weapons/$asset.blend" -t 2 --python-exit-code 1 \
    --python tools/blender/muzzle_brakes/check.py || break
done
```
