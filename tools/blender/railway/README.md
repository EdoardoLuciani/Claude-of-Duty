# C-MORE Railway

Original game art based on the polymer RW red dot. No P320 fit. The build checks its
envelope and lens diameter against the manufacturer's RW spec; part contours follow photos.
`MOUNT_base` is the rail contact and `SOCKET_sight` the lens centre
([attachment contract](../../../ARCHITECTURE.md#attachments)).

```sh
blender -b --python-exit-code 1 --python tools/blender/railway/build.py   # -- --output DIR --render
bun build/models.ts railway
bun tools/capture.ts --weapon=rifle --optic=railway --shot=ads
```

References: [RW](https://cmore.com/Item/RW), [base](https://cmore.com/Item/RW-Base),
[parts illustration](https://cmore.com/media/CMS-IS-RW-041608.pdf),
[angle gallery](https://www.optics-trade.eu/en/c-more-railway-red-dot-sight.html). Photos are
never textures or build inputs.
