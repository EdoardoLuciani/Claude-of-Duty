# Can a field predict solar bounce without receiver codes?

**Yes for much of the signal, no for a faithful replacement of the bake.** A map-specific network predicted all 24 static lux probes within the existing reference bounds. It also passed the moving-receiver gate. Its complete sky downloads are 40% / 29% smaller than develop's VQ (Courtyard / Training Grounds). But its curve RMSE is 4.8× / 3.5× higher, and it does not conserve each receiver's daylight energy. Keep VQ as the default. `OW_SOLAR_FIELD=1` selects the field at **export**, not in a material or via a second download.

## What the model sees

The target is **indirect irradiance for a unit solar beam** at a sided receiver and solar hour. The bake supplies training observations, not inference inputs. There is no encoder, receiver ID embedding, fitted gain, residual code, or table of training days in the field asset. The existing chart **is** an input: this is not lighting from an unobserved scene. Direct sky and reflected diffuse sky continue to use their original measurements.

- **Where:** chart-space position in metres (including plane depth), world-space normal, material class, clipped-sheet flag and four tangent clearances.
- **What the receiver sees:** visible solid angle and its directional moment from the published cones; the 16 directional reflected-sky weights. A reflected-sky integral supplies a useful scale `A = (0.0001 + sum(weights)/(2π))^(1/4)`. This is available without a solar trace. A zero sector sum doesn't prove there is no solar reflection.
- **Shared spatial parameters:** tetrahedrally interpolate twelve channels on each of three hashed lattices (1.75, 4 and 10 metres). Only the finest distinguishes chart facing. All receivers in a simplex use the same four vertices; distant hash collisions also share parameters. Table sizes are fixed, not proportional to chart density. The spatial MLP is `80 → 96 ReLU → 96 ReLU → 64`. Together the grids and MLP are **1,078,784 raw bytes per map** in FP16.
- **When:** the outputs are coefficients of overlapping linear hat functions in **continuous solar hour**. Interpolate two neighbouring coefficients, clamp at zero and square to recover irradiance. Outside the sampled day the response is zero. Hour identifies the sun on this site's **one** sampled path. The experiment says nothing about other sun paths, moved walls or other maps.

The checked Bun trainer minimizes error in `2 sqrt(irradiance) / A`. It forms the temporal normal equations **only from the training receivers and times**, then trains the spatial parameters in minibatches with Adam and sparse grid updates. A weak penalty on differences between adjacent time coefficients keeps poorly observed intervals from oscillating. Dropping the finest grid on one eighth of training samples asks the network to make a prediction from coarser context too. No reference-probe coordinates or lux measurements enter the fit.

At map load, TS constructs the inputs from the static charts. Three WGSL affine passes run the MLP over the map, fold `A/2` into the outputs, and release the feature, weight and hidden-layer textures. The retained amplitudes are **inferred activations, not downloaded latents**: 19.75 / 6.31 MiB of padded RGBA16F, versus 79.00 / 25.25 MiB of expanded knot pairs in #1058. On a lighting update the surface and air passes sample the time head; materials read the usual lit atlas. Alpha, beam colour/intensity, direct sky, air interpolation and local-probe integration are not trained.

## Against the two shipping-format baselines

Both maps use the same trace keys as the [#1058 codec study](https://github.com/EdoardoLuciani/Claude-of-Duty/blob/071dce6886733f0bac35e535a1268a0e1a135b1a/docs/sky-bounce-codec.md). VQ is develop `6a121c2e` (SKYT v8); AE is #1058 `071dce68` (predictive autoencoder, SKYT v10, whole day decoded at load). The field is SKYT v11. Each cell is **Courtyard / Training**.

| Metric                     |            Develop VQ |              #1058 AE |               Solar field |
| -------------------------- | --------------------: | --------------------: | ------------------------: |
| Curve RMSE, unit beam      |   .0008830 / .0006478 |   .0004300 / .0003736 |       .0042078 / .0022940 |
| Receiver RMSE / peak, p95  |         3.28% / 2.83% |         2.13% / 1.30% |           22.29% / 19.05% |
| Daily energy error, L1     |       .0360% / .0388% |       .0362% / .0386% |           5.292% / 2.284% |
| Complete sky, gzip bytes   | 8,182,522 / 1,612,662 | 8,356,679 / 1,574,676 | **4,934,625 / 1,139,237** |
| Fit time, seconds          |           5.31 / 1.26 |           8.94 / 2.47 |           190.99 / 125.10 |
| Static reference in bounds |           21/21 / 3/3 |           21/21 / 3/3 |               21/21 / 3/3 |

RMSE includes **all** 161,739 / 51,656 receivers × 128 FP32 knots, including unlit days. P95 excludes zero-peak days. Energy error sums the **absolute** difference of the predicted and traced trapezoidal day integrals per receiver, then divides by total traced energy. Gzip is the entire validated level-9 sky asset, not weights alone; field headroom under 8 MiB is 3,453,983 / 7,249,371 bytes. Fit is a timed CPU fit through packed weights/codes, excluding tracing, serialization and gzip, on Ryzen 9 9950X. The baselines were re-scored from their packed models. The field row uses **native GPU readback** of every conditioned amplitude followed by the time head at every trace hour. Largest absolute amplitude differences from the TS half-storage reference were .000977 / .000733 (in square-root irradiance, not lux).

The field had no measured jump at the checked trace or control knots, no night bounce with a nonzero beam, and passed the scans, wall, scene-linear luminance, depth and shimmer checks. On current develop's ten dynamic Courtyard samples the mean absolute error was **.400 stops** vs VQ's **.386**; #1058 predates this additional gate. For scale, the field gave 69.28 lux vs the path reference's 69.20 at the afternoon window pier, and 2,235 vs 1,997 lux under the afternoon balcony. These are checks of the **composed** light field, not proof of matching every solar curve.

### GPU cost

| Metric (Courtyard / Training)                          |    Develop VQ |        #1058 AE |       Solar field |
| ------------------------------------------------------ | ------------: | --------------: | ----------------: |
| Whole fixed-clock frame, GPU ms                        | 2.409 / 1.431 |   2.423 / 1.511 |     2.414 / 1.418 |
| Field dispatches on unchanged frame                    |         0 / 0 |           0 / 0 |             0 / 0 |
| Noon seek incl. surface + air, GPU µs                  | 48.24 / 30.80 |   30.56 / 17.08 |     45.68 / 23.80 |
| Dirty surface + air alone, GPU µs                      | 35.80 / 23.24 |   30.52 / 17.00 |     45.76 / 23.84 |
| Isolated interval decode, warm after consumers, GPU µs |  17.88 / 9.56 |     no dispatch |       no dispatch |
| Condition or expand once per load, GPU µs              |   no dispatch | 345.16 / 101.44 | 2,225.72 / 899.52 |
| Complete sky setup + submission, CPU ms                |  205.1 / 74.0 |    218.5 / 79.9 |     335.6 / 134.9 |

The field removes the interval decoder but makes each dirty combine more expensive. It costs substantially more to initialize than either baseline. The stationary frame measurements are close; they are not evidence of an FPS improvement.

Native Chromium WebGPU, RX 9070 XT (RDNA 4, not fallback), 960×540 lockstep capture at noon. Times are medians of three run medians, cycling develop / field / #1058. Frame is the sum of render and compute GPU pass timestamps (not FPS or wall time). Frame/update groups use 12 warm-ups and 32 samples. An unchanged frame dispatches **no solar or surface/air work**; the rest of the game still renders. A seek replays the live update list through surface + air, excluding sky revisions and local-probe work. Dirty-only is those two consumers alone. “No dispatch” is an empty list, not a timestamp of zero. Don't add isolated timings. Load uses the real uncompressed asset and ordinary `setSkyTransfer`, one warm-up and three measured loads per run. GPU timestamps exclude upload and allocation. JS submission wall time includes chart setup and staging, not download or total time to play. #1058 is timed on its own renderer, which predates develop's local-probe change. Its published load-only microbenchmark re-staged a warm kernel; these load numbers recreate the map field.

## What transferred to unseen samples?

A **separate fit** excludes whole hashed 4 m cubes across faces, then one eighth of the remaining chart addresses. It never sees solar labels for 18,424 interleaved + 14,229 block-held receivers in Courtyard, or 6,024 + 3,334 in Training. Every eighth knot is omitted globally (112 of 128 hours remain). The inputs at withheld sites still include the original static sky charts. Neighbouring targets can be correlated by the bake's sampling and pooling. These splits test prediction of missing **solar** transport, not ray-free acquisition or generalization to new geometry.

| Evaluation subset              | Courtyard RMSE | Training RMSE |
| ------------------------------ | -------------: | ------------: |
| Fitted receivers, fitted times |        .004058 |       .002174 |
| Fitted receivers, unseen times |        .004124 |       .002480 |
| Unseen addresses, fitted times |        .006574 |       .003492 |
| Unseen addresses **and** times |        .006654 |       .003628 |
| Unseen cubes, fitted times     |        .008985 |       .004259 |
| Unseen cubes **and** times     |        .009056 |       .004513 |

The static measurements predict much more than an average day: the training-set mean curve (interpolated at withheld times) gets .02334 / .02123 RMSE across unseen sites. With the **same fit budget but frozen zero grids**, the MLP alone gets .007384 / .003917 on unseen addresses at fitted times. The grids help locally, but the no-grid model does **better** in unseen cubes (.007568 / .004177). Local scene structure was learned; some of it doesn't transfer across even a room-sized gap.

Removing **every observation from 14:30 to 16:30** instead of interleaved knots leaves 117 training times. At the missing 11 knots, fitted-receiver RMSE is .006283 / .003300, or .010226 / .004684 when the whole cube is also missing. A smooth continuation cannot know the detailed timing of a shadow crossing an unseen arc.

### Failures that guided the experiment

- A smaller fourth-root MLP with 2 m triplanes got .007458 / .004613 full-fit RMSE and 11.01% / 6.49% energy error. It passed the scans but missed four static Courtyard lux checks, including the floor at clutter and the afternoon balcony. Equal positions on a plane were too little context.
- A three-scale 3D grid with 64-wide layers but unscaled square-root targets improved absolute RMSE (.004808 / .002962) at the expense of dark receivers (p95 ≈42% / 38%). Scaling by reflected-sky flux and siding the fine grid brought p95 down to 26% / 23%; that smaller model still missed the afternoon balcony (2,652 vs 1,997 lux). The wider time head, wider network and fine-grid dropout improved both fit and held-out error. These early CPU scores are exploratory points, not native timings for the final architecture.
- Even the final network rounds off sharp transitions. As a diagnostic, fit the same 64 temporal hats in square-root space **independently per receiver** with the same first-difference penalty. That non-deployable fit gets .000804 / .001095 RMSE: the time basis itself loses detail, and the larger field error is not just temporal sampling. On traced **zero** days the field's p95 predicted peak was 1.08e-5 / 3.87e-7, but maxima reached .00225 / .000204. There is no exact zero mask or calibrated daily gain to hide these errors.

## Reproduce

Use a free `PORT` on a native adapter for the browser runs. Keep the export environment set for dev-server startup. No Python, ROCm library, new npm dependency, remote inference or committed generated world asset is required.

```sh
# Default build and VQ fit/score
bun tools/export-world.ts
bun tools/measure-solar-field.ts --fit

export OW_SOLAR_FIELD=1
bun tools/export-world.ts
bun tools/export-world.ts --check  # exact rebuild from trace
bun tests/e2e/sky-reference.ts     # unchanged accuracy thresholds
bun tests/e2e/sky-reference.ts --time-field  # timing only + native control readback
bun tools/measure-solar-field.ts --native
bun tools/measure-solar-field.ts --holdout
bun tools/measure-solar-field.ts --holdout --no-grid
bun tools/measure-solar-field.ts --holdout --hour-gap
unset OW_SOLAR_FIELD
```

The normal exporter switches back to VQ after `unset`. Both modes bind the same cooked collision, transform, static receiver charts, site and clock in `.cache/sky-transfer/*.trace`; they use distinct encoded-product slots. Trace keys, Courtyard then Training:

```
b83185f57da6a9f27e0efa915d2520bf4c392070235321e71d95257d0a11cbd4
cc2d9668f64ea6ad6b69ec0034a1f264981dad7bc7de590c5a0709d68bd82d3f
```
