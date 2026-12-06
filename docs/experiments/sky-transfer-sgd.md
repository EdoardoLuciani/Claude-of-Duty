# A learned codec for diffuse solar bounce

**Decision: keep SKYT v6.** The SGD candidate better reconstructs both cached fields and halves the GPU time to resolve a clock interval. It does not clear the independent scene-linear lux gate. Neither the shipping decoder nor the gate was changed.

The baseline is `8e71df24` (`37c887c4` adds only the scorer). The complete, runnable [candidate is `2fc0b5e0`](https://github.com/EdoardoLuciani/Claude-of-Duty/commit/2fc0b5e083b0ca0f0fb560bf582c31b89829cb46); it was reverted, not put behind a runtime flag.

## What was trained

Each receiver has one byte per four consecutive clock knots and one FP16 gain. Each byte selects a four-vector from that clock window's learned dictionary. Concatenating the vectors gives a whole-day shape `w`. For a traced curve `y`, the encoder selects the nearest word to each patch of `x = sqrt(y / peak(y))`. A black receiver needs no fit.

There is **one reconstruction loss**, `sum(dt * (x - s*w)²)`, with `s = ||x|| / ||w||` and both norms weighted by the trapezoidal clock widths `dt`. One seeded shuffle visits every lit receiver. SGD updates its selected words, differentiating through `s` so errors at different hours of the same receiver are coupled. The final assignments use the published FP16 dictionary. The encoder folds `sqrt(peak(y))*s` into the gain: squaring `gain*word` recovers unit-beam irradiance and conserves the traced daylight integral up to packing precision.

No context search, eigensolver, ridge regression, gate features, exponent selection or discrete repair pass. The fitter and its linear algebra went from 412 to 133 lines of TypeScript. The decoder fetches only the one or two words needed for four adjacent knots. It keeps the existing monotone Hermite clock, outside-day behavior, sky cones, scatter and surface/air interpolation.

## Same-trace comparison

| Metric                                         | Survival v6 | Survival SGD | Training v6 | Training SGD |
| ---------------------------------------------- | ----------: | -----------: | ----------: | -----------: |
| Curve RMSE (unit beam)                         |    0.001674 |     0.000953 |    0.001311 |     0.000651 |
| Receiver RMSE / peak, p95                      |       5.17% |        3.30% |       4.25% |        2.84% |
| Day-integrated energy error                    |      1.351% |       0.036% |      1.396% |       0.039% |
| Complete SKYT, raw bytes                       |  16,707,681 |   16,353,287 |   5,662,288 |    5,506,604 |
| Complete SKYT, shipped gzip bytes              |   7,778,628 |    7,940,434 |   1,550,313 |    1,703,463 |
| Fit only, seconds                              |       30.75 |         5.10 |       11.27 |         1.26 |
| Four-knot GPU decode, µs                       |       66.48 |        32.52 |       25.92 |        12.28 |
| `sky-reference` lux measurements within bounds |       21/21 |    **19/21** |         3/3 |          3/3 |

- **Distortion:** compare the published, decoded asset with all 128 FP32 trace knots of all 150,767 / 51,412 receivers, including zeros. The percentile uses only receivers with positive peak. Energy error is `sum_i |integral(decoded_i - traced_i)| / sum_i integral(traced_i)`, using the actual nonuniform knot times, not a signed average that lets receivers cancel. These are reconstruction measurements on training data, not independent lighting references.
- **Rate:** the bounce payload shrank from 36 to 34 bytes per receiver and from 118,396 to 65,536 shared bytes. Its indices compress less well: whole-asset downloads **grew** by 2.1% / 9.9%. Both remain within the existing size budgets.
- **Fit:** median of three `fitTransfer` calls per codec/map in fresh Bun processes, excluding trace I/O, gzip and world export. Bun 1.4.5 on a Ryzen 9 9950X. As a cross-check, `export-world --check` itself logged 29.17 → 4.99 s on Survival and 8.13 → 1.80 s on Training.
- **Runtime:** native Chromium/WebGPU, Radeon RX 9070 XT (RADV). At noon in lockstep, time just the production `bounceKernel` with GPU timestamp queries (12 warm-ups; p50 of 32 dispatches per map). This is an interval change, **not** frame time or the sky/volume solve. For lit receivers it replaces 51 texture loads with at most five; the 16 KiB CPU-to-GPU clock upload per daylight interval disappears. GPU receiver inputs go from 80 to 34 bytes per receiver before texture padding.

## Why not adopt it?

The unchanged `tests/e2e/sky-reference.ts` passes on v6. With SGD it reports the following out-of-bound emitted measurements (the assertion exits at the first). As a control, we also sent the four relevant **uncompressed cached FP32 knots** for every receiver to the interval kernel, bypassing only the code lookup and gain. Same Hermite interpolation, sky, beam, geometry, probe and reference paths:

| Survival: floor at clutter | v6 lux | SGD lux | No codec lux | Path reference lux | Gate minimum lux |
| -------------------------- | -----: | ------: | -----------: | -----------------: | ---------------: |
| 16.5 h                     | 146.01 |  140.93 |       140.81 |      175.79 ± 3.89 |           145.53 |
| 19.2 h                     |  35.15 |   34.12 |        34.59 |       41.75 ± 1.04 |            34.44 |

Both codecs passed the clock-knot continuity, indirect image scans, cross-wall air, sun/shade and moving-plaster checks. The FP32 control **also fails at 16.5 h**: better compression fidelity alone cannot resolve that gap. At 19.2 h the control passes and the candidate does not. A useful next experiment is to resolve the afternoon discrepancy with uncompressed bounce first, then retest the codec. Do not bias the fit toward this probe or relax the lighting tolerance.

## Reproduce

Use separate worktrees at `37c887c4` and `2fc0b5e0`. Seed them with the same `.cache/sky-transfer/*.trace` and the other [local asset products](../../tools/worldgen/README.md). Run sequentially in each worktree:

```sh
bun ci
bun tools/export-world.ts
bun tools/export-world.ts --check
bun tools/measure-sky-codec.ts
PORT=5389 bun tests/e2e/sky-reference.ts  # use a free port, on native WebGPU
```

The scorer checks the receiver addresses and prints the input trace key. These runs used `9398378718036491309c9955a5cd2d8d2c306d0ef3e05c1ef1164f7e4a7d752d` (Survival) and `d30873280942bbeede77af0fa22229e0dd25aa494903cab9205f66fe43860ec4` (Training). Both revisions passed `bun run verify` and byte-exact `export-world --check` on this machine. **No soft check or CI change.**
