# A learned codec for diffuse solar bounce

**Decision after the #1053 rebake: do not ship this version.** Both codecs now pass the native lighting gate. The remaining blocker is delivery size: the SGD Survival sky asset is 8,418,576 bytes gzipped, **29,968 bytes over the 8 MiB limit**. Training Grounds is within budget. Neither the limit nor the tests were changed.

[PR #1052](https://github.com/EdoardoLuciani/Claude-of-Duty/pull/1052) is stacked on [#1053](https://github.com/EdoardoLuciani/Claude-of-Duty/pull/1053), which adds chart coverage for the missed cushion facet. Compare the merge with v6 and its scorer (`b561508f`) against the restored SGD implementation and its scorer (`66eaf156`). Both include the same `037b88a2` bake fix. The codec is unchanged from `2fc0b5e0`.

## Model

Each receiver has one byte per four consecutive clock knots and one FP16 gain. Each byte selects a four-vector from that clock window's learned dictionary. Concatenating the vectors gives a whole-day shape `w`. For a traced curve `y`, the encoder selects the nearest word to each patch of `x = sqrt(y / peak(y))`. A black receiver needs no fit.

There is one reconstruction loss, `sum(dt * (x - s*w)²)`, with `s = ||x|| / ||w||` and both norms weighted by the trapezoidal clock widths `dt`. One seeded shuffle visits every lit receiver. SGD updates the selected words through `s`, so different hours of a receiver contribute to the same gradient. Final assignments use the published FP16 dictionary. The encoder folds `sqrt(peak(y))*s` into the gain; squaring `gain*word` recovers unit-beam irradiance and conserves the traced daylight integral up to packing precision.

The fitter and its linear algebra shrink from 412 to 133 lines of TypeScript. There is no context search, eigensolver, ridge regression, gate lift or discrete code repair. The GPU fetches the one or two words containing four adjacent knots, with no interval clock texture upload. The Hermite clock, sky cones, scatter and surface/air interpolation are unchanged.

## Same-trace comparison on #1053

| Metric                                         | Survival v6 |  Survival SGD | Training v6 | Training SGD |
| ---------------------------------------------- | ----------: | ------------: | ----------: | -----------: |
| Decoded curve RMSE (unit beam)                 |    0.001533 |      0.000883 |    0.001356 |     0.000648 |
| Receiver RMSE / peak, p95                      |       4.93% |         3.28% |       4.26% |        2.83% |
| Day-integrated energy error                    |      1.343% |        0.036% |      1.309% |       0.039% |
| Whole sky asset, raw bytes                     |  17,819,889 |    17,443,551 |   5,687,812 |    5,531,640 |
| Whole sky asset, gzip bytes                    |   8,245,088 | **8,418,576** |   1,568,843 |    1,721,086 |
| Fit only, seconds                              |       28.03 |          5.09 |        7.23 |         1.21 |
| Four-knot GPU resolve, µs                      |       70.60 |         36.12 |       24.28 |        10.44 |
| `sky-reference` lux measurements within bounds |       21/21 |         21/21 |         3/3 |          3/3 |

- **Distortion:** decoded emitted assets vs all 128 FP32 trace knots on all 161,739 / 51,656 receivers. The percentile uses rows with positive peak. Energy error is `sum_i |integral(decoded_i - traced_i)| / sum_i integral(traced_i)` on the nonuniform clock. These are training-field reconstruction measurements, not the independent lighting reference.
- **Rate:** the bounce payload falls from 36 to 34 bytes per receiver and from 118,396 to 65,536 shared bytes. The indices compress less well; the complete downloads grow by 2.1% / 9.7%.
- **Time:** median of three fit-only calls per codec/map in fresh Bun 1.4.5 processes on a Ryzen 9 9950X, excluding trace I/O and gzip. GPU figures time only the native production `bounceKernel` at noon (Radeon RX 9070 XT, 12 warm-ups, p50 of 32 timestamp queries), not whole frames.

## Independent lighting and delivery gates

| Survival: floor at clutter | v6 lux |    SGD lux | Path reference lux (95% CI) |
| -------------------------- | -----: | ---------: | --------------------------: |
| 12:00                      | 136.88 |     134.58 |               134.82 ± 2.22 |
| 16:30                      | 178.27 | **173.93** |           **173.85 ± 3.93** |
| 19:12                      |  42.65 |      42.67 |                41.06 ± 1.03 |

Both codecs pass the unchanged knot, scan, air, sun/shade, strafe and wall-depth checks. SGD also passes native `world-smoke.ts`. For v7 these browser tests used a local server serving the already-emitted v7 bundle, because normal dev startup enforces asset validation before listening. This measures the renderer; it is not a passing build.

`export-world --check` matched the rebuilt bytes on both maps for both codecs. On v7 the command then exits nonzero in `validate-world-assets.ts` at `TRANSFER_GZIP_LIMIT` (8,388,608 bytes). `bun run verify` stops at that same check. Running the smoke suite separately gives 113 passes and two failures, both consumers of that validator (`smoke-world-validator` and `smoke-world-build-cache`).

**Possible next step, not applied:** in memory only, store each receiver's word index as a byte difference from its index in the preceding clock window. With the same gzip level this gave 8,293,578 bytes on Survival and 1,702,362 on Training. Undoing the differences recovered the entire original uncompressed asset byte for byte. That is a packing experiment, not the size or validation result of the branch.

To reproduce the scoring, seed worktrees at `b561508f` and `66eaf156` with the same #1053 `.trace` files and [local asset products](../../tools/worldgen/README.md). Run `bun ci`, `bun tools/export-world.ts`, `bun tools/export-world.ts --check`, and `bun tools/measure-sky-codec.ts` in each. On v7 the two export commands emit or verify both maps before the expected budget failure. The scorer checks receiver order; the trace keys are `0d28f1d8d8edd1bf268e9bd3474fa22736883d2f3b93765edd70f170743fd3a0` and `ababf71474bba123b4e97868f57243a5e831407cfb0b96fe29db82d09caf8207`. For the lighting gate run `PORT=<port> bun tests/e2e/sky-reference.ts` against that checkout's native game and emitted assets.
