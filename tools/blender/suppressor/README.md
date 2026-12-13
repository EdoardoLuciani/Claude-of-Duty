# Shared suppressor (SRD762Ti)

Cook id `srd762ti`; shared can helpers live in `../can.py`. Mounted by the M4, MCX, MPX and
EVOLYS (the M4 and MPX through authored adapters).

`SOCKET_mount` is the rear seating plane at the origin and `SOCKET_muzzle` the endcap face,
in metres with unit scale. `MUZZLE_device` holds the removable base device; optional
`MUZZLE_device_removed` holds the adapter shown with the can fitted.

Never scale this can for another calibre. The AX338, P320 and M590 use their own
[.338](../suppressor338/README.md), [9mm](../suppressor9mm/README.md) and
[12-gauge](../suppressor12g/README.md) cans via `fits.muzzle.suppressor.model`; the player
always buys one `suppressor`.
