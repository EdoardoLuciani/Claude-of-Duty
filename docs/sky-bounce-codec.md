# Solar-bounce codec

## GPU-first result: predecode canonical knot pairs

**A daylight interval change no longer dispatches a decoder.** SKYT v10 still ships the trained predictive autoencoder. At map load, a tiled WGSL pass expands every receiver's day into an immutable RGBA16F texture array. Each texel holds two normalized irradiances and their monotone tangents. A seek changes a uniform. Surface lighting reads one texel for even intervals and two for odd intervals (including noon); air lighting reuses the finished surface result. No network runs in a material, per frame, or on a clock seek.

| Metric                                            | Courtyard v9 |   Courtyard v10 | Training v9 |    Training v10 |
| ------------------------------------------------- | -----------: | --------------: | ----------: | --------------: |
| Standalone noon interval decode, GPU µs           |        35.88 | **no dispatch** |       12.60 | **no dispatch** |
| Noon interval **including surface + air**, GPU µs |        45.20 |       **30.20** |       24.80 |       **16.84** |
| Surface + air alone, GPU µs                       |        35.32 |           30.20 |       17.52 |           16.84 |
| Whole-day expansion, GPU µs, **once per map**     |            — |          269.20 |           — |           88.48 |
| Curve RMSE, unit beam                             |     .0005683 |    **.0004300** |    .0004698 |    **.0003736** |
| Receiver RMSE / peak, p95                         |        2.31% |           2.13% |       1.82% |           1.30% |
| Daily energy error, L1                            |       .0357% |          .0362% |      .0388% |          .0386% |
| Complete sky, gzip bytes                          |    7,854,578 |       8,356,679 |   1,469,703 |       1,574,676 |
| Bytes below 8 MiB                                 |      534,030 |          31,929 |   6,918,905 |       6,813,932 |
| CPU fit, seconds                                  |         1.70 |            8.94 |         .50 |            2.41 |
| Native lux probes in bounds                       |        21/21 |           21/21 |         3/3 |             3/3 |

**Measurement.** Same trace keys, all receivers, Ryzen 9 9950X, native Chromium WebGPU on RX 9070 XT. GPU cells are the median of three run medians, each with 12 warm-ups and 32 timestamp queries. For the first row we reran the **unmodified** v9 noon benchmark at `0cf3728e` (original publication: 35.84 / 13.16 µs). In the paired whole-path runs the controller captured the actual update list on a seek back to noon; no sky revision, view-probe work or frame rendering is included. “No dispatch” is an empty list, **not a timestamp of zero**. Do not add the isolated times: for example, with the GPU already busy after timing the consumers, the v9 decode alone was 15.08 / 7.68 µs. The measured whole path is **33% / 32% faster**. The load figure times the actual full-map kernel with the published model re-staged, not JS, allocation, upload or total loading-screen time. A short fixed-clock session may not amortize it.

**Memory and precision.** The pair cache is **79.00 / 25.25 MiB**. After subtracting the old resident tile codes and accounting for the smaller FP32 sky plane and new lit-surface plane, the net increase is **67.89 / 21.70 MiB** (texture payloads, not driver allocations). Upload scratch is disposed immediately after submission. CPU parse + stage of uncompressed bounce input was 26.5 → 27.0 / 7.6 → 7.7 ms (median of seven warm runs, excluding the GPU). Keep gain² in the sky plane's FP32 alpha: dark receivers don't have to represent absolute irradiance in FP16. Each knot has a single stored value for both adjacent intervals. Its tangent is scaled to the outgoing interval; the CPU Hermite basis scales the right tangent for the actual nonuniform span. End intervals remain linear and out-of-day bounce is zero.

**Where the spare bytes went.** The same small network predicts Haar detail. Irradiance-weighted scalar quantizer fits on sampled residuals informed finer shared magnitude levels. For encoding, the rounded analysis latent is the starting point: try nearby centres and mid-band codes, bias pair corrections toward their brighter endpoint, and score the resulting four irradiances. Reassign residuals once both neighbours are fixed. A peak-dependent deadband limits entropy; calibrate gain against the rounded knots used by the GPU. This costs fit time and 502,101 / 104,973 download bytes versus v9. Courtyard's daily energy error is slightly higher, not an improvement on every metric. Wire widths, raw sizes and the 40-byte per-map synthesis network are unchanged; the new level interpretation is versioned. **No CI or export toolchain change.**

### Alternatives tested for the GPU-first pass

- **Full Hermite interval layers:** removing the standalone decode but making both consumers read the layers took 37.68 / 19.32 µs for FP32, or 36.12 / 18.96 µs for absolute FP16 (single exploratory noon runs on the v9 model). Reusing lit surfaces for air brought the FP16 path to 29.40 / 16.52 µs. It still duplicated every interior endpoint. An all-knot readback of the tiled, normalized FP16 variant found **164** unequal adjacent endpoint copies in Courtyard even though all lux probes passed. Canonical pairs remove that failure mode rather than loosening a continuity tolerance.
- **Load kernel layouts:** one lane per interval repeated too much synthesis (650 / 178 µs, FP16). A workgroup sharing all clock tiles cost 875 / 135 µs; it scattered stores on the larger map. Expanding adjacent intervals per lane took 356 / 75 µs. Knot pairs keep the tiled synthesis, halve the cache size versus full interval layers, and avoid duplicate endpoints. These exploratory load timings are not interval costs.
- **Same runtime, different encoder:** disabling the original deadband alone got .000558 / .000463 RMSE. Local centre search on the original levels reached .000542 / .000443; also weighting pair corrections and trying several whole-day gains reached .000519 / .000417 but took 32 / 8 seconds to fit. Narrower residual levels moved the frontier further. A coarse-detail candidate got .000459 / .000378 at 8,390,421 / 1,585,617 bytes, just over the limit. The selected fine-detail point improves both maps and fits. These encoder experiments scored packed curves and complete gzip files; the native gate and full GPU readback below are for the selected point.

**Independent check of the cache:** native texture readback of **all 20,702,592 / 6,611,968 knots**, multiplied by the actual GPU gain² plane, yielded RMSE **.000429975 / .000373553**. Across every interval for 1,024 sampled receivers per map, the maximum absolute unit-beam coefficient difference from the CPU half-precision reference was **5.57e-5 / 4.98e-5**. The native reference also checks both knot parities, the tile seam, linear-end knots and a seek outside daylight with a nonzero beam. These are lighting-field measurements, not FPS claims.

Run `bun tools/export-world.ts --check`, `bun tools/measure-sky-codec.ts --fit` and `bun tests/e2e/sky-reference.ts --time-decode` after export. The timing controller can target a separately served v9 worktree via `PORT`. For the original isolated decode order use the unchanged script in that worktree.

## Original autoencoder study (v9, before the GPU-first pass)

The following measurements and design notes are historical, at `0cf3728e`; “selected” in this section refers to v9.

**Ship the local predictive autoencoder.** Against PR #1052's VQ on the same two bakes, it cuts unit-beam curve RMSE by **36% / 27%** (Courtyard / Training Grounds), and the complete gzipped sky by **4% / 9%**. The learned decoder shrinks from a 65,536-byte dictionary to **40 bytes**. This is not a 1,638× reduction in the field: we spend **64 instead of 32 uncompressed code bytes per receiver**, plus the same two-byte gain. The larger codes are more predictable and compress better.

### V9 measurements

Each cell is **Courtyard / Training Grounds**. RMSE is in thousandths of unit-beam irradiance, over **every** receiver and knot. P95 is the 95th percentile of receiver RMSE divided by that receiver's peak, excluding unlit days. Energy error is the **sum of absolute per-day trapezoidal integral errors** divided by total traced energy, not a signed map-wide difference. Size includes the entire sky asset at gzip level 9; `!` exceeds the **8,388,608-byte** delivery limit. Fit includes analysis, training and final encoding/gain calibration, not tracing, serialization or gzip. GPU time is the actual four-knot compute pass, not frame time.

| Codec / operating point                  |      RMSE ×1000 |         P95 (%) |  Energy error (%) |                Gzip bytes |        Fit (s) |      GPU p50 (µs) | Sky reference¹ |
| ---------------------------------------- | --------------: | --------------: | ----------------: | ------------------------: | -------------: | ----------------: | -------------: |
| VQ, PR #1052                             |     .883 / .648 |     3.28 / 2.83 |     .0360 / .0388 |     8,182,522 / 1,612,662 |    5.23 / 1.26 |     37.80 / 12.36 |           21/3 |
| Dense whole-day AE, 16 latents           |   6.895 / 2.627 |    18.63 / 9.40 |     .0359 / .0390 |     6,488,729 / 1,280,734 |    4.21 / 3.78 |    121.28 / 33.24 |           21/3 |
| Gain/shape AE, 8 knots, 16 bits          |    1.039 / .917 |     6.34 / 4.23 |     .0357 / .0385 |     8,204,720 / 1,574,287 |    3.29 / 1.49 |     35.36 / 11.00 |           21/3 |
| Gain/shape AE, 8 knots, 24 bits          |     .787 / .689 |     5.47 / 3.26 |     .0364 / .0390 |   10,193,338! / 2,046,823 |    3.28 / 1.50 |     35.92 / 12.16 |           21/3 |
| Gain/shape AE, 4 knots, 16 bits          |     .536 / .408 |     2.93 / 1.62 |     .0362 / .0390 |   11,007,241! / 2,124,658 |    3.39 / 1.51 |     31.88 / 13.96 |           21/3 |
| Lapped pair AE, 48 levels                |     .758 / .674 |     4.60 / 2.97 |     .0358 / .0390 |     7,792,716 / 1,499,033 |    3.32 / 2.59 |     37.96 / 14.08 |           21/3 |
| Lapped pair AE, 64 levels                |     .706 / .632 |     4.66 / 2.93 |     .0359 / .0386 |     8,190,495 / 1,588,522 |    3.35 / 2.64 |     38.28 / 14.16 |           21/3 |
| Haar AE, signed planes A, threshold .018 |     .564 / .476 |     2.15 / 1.81 |     .0361 / .0389 |    9,185,724! / 1,750,159 |    2.35 / 1.68 |     41.40 / 14.96 |           21/3 |
| A, .030                                  |     .615 / .511 |     2.26 / 1.98 |     .0361 / .0389 |    8,860,904! / 1,691,414 |    2.40 / 1.68 |     41.28 / 15.08 |           21/3 |
| A, .045                                  |     .670 / .553 |     2.49 / 2.19 |     .0360 / .0390 |    8,628,752! / 1,652,973 |    2.38 / 1.67 |     41.04 / 15.60 |           21/3 |
| Haar AE, zigzag planes B, deadband .024  |     .606 / .506 |     2.23 / 1.94 |     .0361 / .0390 |     7,866,669 / 1,496,298 |    2.38 / 1.74 |     39.36 / 14.28 |           21/3 |
| B, .035                                  |     .688 / .564 |     2.49 / 2.22 |     .0360 / .0390 |     7,611,650 / 1,455,580 |    2.41 / 1.75 |     41.52 / 14.92 |           21/3 |
| B, .045                                  |     .752 / .615 |     2.77 / 2.49 |     .0360 / .0390 |     7,453,367 / 1,428,867 |    2.41 / 1.73 |     41.76 / 14.88 |           21/3 |
| TS, uniform centre, 3-bit details        |     .733 / .616 |     2.76 / 2.75 |     .0356 / .0394 |     8,091,543 / 1,561,565 |     1.58 / .48 |     37.28 / 12.72 |           21/3 |
| TS, adaptive scale, bit planes, λ=.015   |     .581 / .479 |     2.32 / 1.84 |     .0357 / .0387 |     8,122,454 / 1,540,791 |     1.72 / .50 |     33.76 / 11.92 |           21/3 |
| TS, adaptive scale, no deadband          |     .558 / .463 |     2.30 / 1.81 |     .0358 / .0387 |     8,226,360 / 1,531,885 |     1.68 / .50 |     35.52 / 12.96 |           21/3 |
| **V9 selection: adaptive scale, λ=.012** | **.568 / .470** | **2.31 / 1.82** | **.0357 / .0388** | **7,854,578 / 1,469,703** | **1.70 / .50** | **35.84 / 13.16** |       **21/3** |

¹ Counts within the existing lux bounds (21 Courtyard, 3 Training). Both maps also passed the existing knot, scan and interior-lighting gates applicable to them. The research shaders were served with the corresponding gzip payload substituted for `assets.sky`, including for the rejected, oversized products. Shipping results use the normal validated exporter and renderer. No reference tolerances were changed.

### Why this point on the original frontier?

- **Smallest:** the dense AE spends just 16 bytes on a whole day. Its hidden layer is expensive even when evaluating only four outputs. It smears sharp visibility changes, yet still passes the lighting probes. Those probes test the composed light field; they are not a substitute for scoring all the curves. In Courtyard, 34 lit receivers decoded entirely below the last ReLU; a small positive floor before energy calibration avoided a zero denominator, not the shape error.
- **Most accurate in absolute RMSE:** the short-window gain/shape AE. More direction bits help, but direction and contrast remain expensive even in slowly varying regions. Its best point misses Courtyard's limit by 2.62 MB. Predicting pair detail from neighbouring scalar latents alone is cheaper, but loses accuracy in the worst receivers.
- **Best compromise:** predict a low-frequency shape with a very small network, then spend bits on its _errors_. Curves with strong local changes get a larger range of corrections; slight errors in dark parts need no correction. Straight signed bit planes spent too many bytes repeating signs. Even splitting every single bit is not free: losslessly repacking the λ=.015 payload as two nibble planes and one byte plane gave **7,729,439 / 1,449,461** bytes with the same decoded values. Spending some of that saving at λ=.012 leaves **534,030 / 6,918,905 bytes of headroom**. Removing the deadband altogether buys little extra accuracy.
- **Cost that gzip hides:** raw sky grows from 17,443,551 / 5,531,640 to 22,553,703 / 7,119,136 bytes. The padded GPU code planes occupy 10,354,688 / 3,309,568 bytes versus 5,242,880 / 1,720,320 for the old code planes plus dictionary. Gain planes are unchanged. The new loader unpacks and transposes words once; it doesn't expand 128 floats per receiver. Consecutive GPU lanes fetch consecutive receivers at the selected time. There is one less texture, no per-frame weight upload, and **no network in the material shader**. In the paired timing runs the chosen decoder saved about 2 µs on Courtyard and cost about 0.8 µs on Training. That is an interval-change cost, not a per-frame tax.

### What was trained

Each fit uses one map, with no clock or spatial holdout: this is compression of a known field, not prediction of new geometry. All fits see peak-normalized square roots. Each final FP16 gain restores the traced day integral against the quantized decoder actually emitted.

- **Dense:** `128 → 96 ReLU → 16 tanh`, straight-through byte quantization, `16 → 64 ReLU → 128`. Adam, 6,000 minibatches of 512 lit days. The GPU shares the hidden evaluation across four output rows.
- **Gain/shape:** remove each patch's mean, fold its orientation, and divide by RMS contrast. An MLP (`patch → 24 ReLU → tanh`) encodes its direction into two 4-level scalars or three 8/8/4-level scalars. The decoder has 12 ReLUs. Fit on 2,200 minibatches mixing high-contrast and other active patches. The finite shape-only decoder can be tabulated exactly before rounding to FP16; the GPU combines that output with a quantized local mean and fitted signed contrast. The encoder predicts these scalars directly; it never searches the table for a nearest word.
- **Lapped pair:** six root samples feed a 12-ReLU analysis filter with a pair-mean skip; five adjacent quantized latents feed an eight-ReLU antisymmetric pair decoder. Joint straight-through training, 2,400 minibatches. No high-frequency side channel.
- **Haar A/B prototypes:** a strided `4 → 8 ReLU → 1` analysis filter, and `2 → 8 ReLU → 3` synthesis of detail from neighbouring centres. 1,700 minibatches; quantize the three prediction errors as scalar side channels. A used two's-complement planes and moved the first quantizer threshold. B folded the signs and explicitly zeroed innovations inside the deadband. These prototype timings include their own texture-based decoders, not timings borrowed from the final shader.
- **Shipping transform:** the learned analysis filter combines the positive and negative halves of the four mean-centred roots. A companded scalar bottleneck and shared `2 → 4 ReLU → 3` synthesis filter are trained together using Adam and a straight-through gradient. The base loss is squared root reconstruction in Haar coordinates. After rounding the synthesis weights to FP16, the encoder quantizes signed mid/pair residuals in units of the local contrast; λ controls the deadband in root space. The GPU evaluates the actual MLP from uniforms for at most two output tiles, adds the innovations, inverts the Haar transform and forms the existing monotone Hermite coefficients. No learned dictionary or nearest-neighbour search.

### Reproducing the v9 measurements

Bun 1.4.5, Ryzen 9 9950X; native Chromium WebGPU on RX 9070 XT (RDNA 4, not a fallback adapter). The VQ baseline is `ed63b7e0`. Both trace slots were reused: 161,739 / 51,656 receivers × 128 FP32 knots, including 155,198 / 40,096 lit receivers. Trace keys: `b83185f57da6a9f27e0efa915d2520bf4c392070235321e71d95257d0a11cbd4` / `cc2d9668f64ea6ad6b69ec0034a1f264981dad7bc7de590c5a0709d68bd82d3f`.

```sh
bun tools/export-world.ts
bun tools/export-world.ts --check
bun tools/measure-sky-codec.ts --fit
bun tests/e2e/sky-reference.ts --time-decode
```

Scores use the packed codes, gains and weights, not unconstrained network outputs. A separate readback checked all four GPU Hermite coefficients at 1,024 receivers per map, at intervals 1, 62–65 and 127: maximum absolute error from the CPU decoder was **5.9e-8 / 8.9e-8**. GPU timings are timestamp queries for the noon interval over the entire map (12 warm-ups, median of 32 measurements). The VQ and shipping GPU rows are the median of three alternating A/B runs (single-pass timings also varied with device clocks). They exclude other lighting dispatches and do not claim a frame-rate improvement. Baseline and shipping CPU fits are medians of three; prototype times are individual CPU training plus final encoding measurements.

**Toolchain:** PyTorch 2.9.1+cpu was used for the research fits in an external Python 3.13 venv. Neither Python, PyTorch nor ROCm is needed to export, check, build, run CI or play the game. Both the selected trainer and the wire encoder are checked TypeScript; `--check` still performs an exact rebuild. No new package, runtime fetch or CI step.
