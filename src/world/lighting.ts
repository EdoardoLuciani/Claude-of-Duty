const OUTAGE = Object.freeze({
  hour: 21,
  flickerSeconds: 2.1,
  flickerCycles: 3,
  darkSeconds: 90,
  /** Lamps warm up at an even rate in stops, slow enough for the camera to follow. */
  warmUpSeconds: 8,
  warmUpStops: 10,
});

// One failure per run; elapsed starts at -1. Caller supplies scaled time.
export function tickStreetlightOutage(
  state: { elapsed: number },
  dt: number,
  hour: number
): number {
  if (state.elapsed < 0) {
    if (hour >= OUTAGE.hour) state.elapsed = 0;
    else return 1;
  } else {
    state.elapsed += dt;
  }
  if (state.elapsed < OUTAGE.flickerSeconds) {
    const phase = (state.elapsed * OUTAGE.flickerCycles) / OUTAGE.flickerSeconds;
    return phase % 1 < 0.5 ? 1 : 0;
  }
  const warm = (state.elapsed - OUTAGE.flickerSeconds - OUTAGE.darkSeconds) / OUTAGE.warmUpSeconds;
  return warm < 0 ? 0 : 2 ** (OUTAGE.warmUpStops * (Math.min(1, warm) - 1));
}
