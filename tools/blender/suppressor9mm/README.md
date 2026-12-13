# Compact 9mm booster suppressor

Original game art for the P320 only (`fits.muzzle.suppressor` model `suppressor9mm`); not a
scaled SRD762Ti. `SOCKET_mount` is the rear piston seating plane and `SOCKET_muzzle` the
endcap exit. The builder ray-tests a clear bore; the P320
[fit check](../p320/README.md#compact-9mm-suppressor) covers hands, slide and sightline.

```sh
blender -b -t 4 --python-exit-code 1 --python tools/blender/suppressor9mm/build.py
bun build/models.ts suppressor9mm
bun tools/capture.ts --weapon=pistol --muzzle=suppressor --shot=ads --out=/tmp/p320-can.png
```
