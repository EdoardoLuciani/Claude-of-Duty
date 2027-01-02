import { NoColorSpace, type Texture, Vector3, Vector4 } from 'three';

import { loadPngTexture } from '../core/pngtex.ts';
import type { Health } from './health.ts';

/** Below these the treatment draws nothing. A splash this faint reaches no blood on the map. */
const INVISIBLE = 0.004,
  INVISIBLE_SPLASH = 0.04;

/** Injury seen through the eye, which the renderer draws: the edges close in, and there is blood
 * on the lens. */
export class Injury {
  /** Injury, heartbeat and hit flash, each 0..1. */
  readonly state = new Vector3();
  /** Screen directions (y down) of two recent hits. */
  readonly hits = new Vector4(0, 0, 0, 0);
  /** -1 mirrors the blood, so that one injury does not look like the last. */
  mirror = 1;
  /** Whether there is anything to draw. */
  visible = false;
  /** Where blood lies on the lens and how wet it must get to show. */
  declare map: Texture;
  /** Settles once `map` is in place. */
  loaded: Promise<void> | null = null;

  load(): void {
    this.loaded = loadPngTexture('models/proc/lens-blood.png', NoColorSpace).then((map): void => {
      this.map = map;
    });
    // Whoever awaits `loaded` reports the failure, even if startup stops before that.
    this.loaded.catch((): void => {});
  }

  sync({ effect, pulse, hitFlash, splashes: [a, b] }: Health): void {
    const visible =
      Math.max(effect, hitFlash) > INVISIBLE || Math.max(a.length(), b.length()) > INVISIBLE_SPLASH;
    if (this.visible && !visible) this.mirror *= -1;
    this.visible = visible;
    this.state.set(effect, pulse, hitFlash);
    this.hits.set(a.x, a.y, b.x, b.y);
  }
}
