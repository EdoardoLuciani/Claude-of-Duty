/** Sparse finite environmental recordings and distant combat; no continuous bed. */
import type { Rng } from '../core/rng.ts';

/** Divides the gaps between distant shots and blasts: lower means longer gaps. */
const INTENSITY = 0.35;
interface AmbientApi {
  distantVolley(): void;
  distantBoom(): void;
  oneShot(): void;
}

export class Ambience {
  rng: Rng;
  api: AmbientApi;
  _timers: { volley: number; boom: number; oneshot: number };
  constructor(rng: Rng, api: AmbientApi) {
    this.rng = rng;
    this.api = api;
    this._timers = {
      volley: rng.range(3, 11),
      boom: rng.range(14, 44),
      oneshot: rng.range(5, 17),
    };
  }
  update(dt: number): void {
    const r = this.rng,
      T = this._timers;
    T.volley -= dt;
    if (T.volley <= 0) {
      T.volley = r.range(2.5, 12) / INTENSITY;
      this.api.distantVolley();
    }
    T.boom -= dt;
    if (T.boom <= 0) {
      T.boom = r.range(16, 50) / INTENSITY;
      this.api.distantBoom();
    }
    T.oneshot -= dt;
    if (T.oneshot <= 0) {
      T.oneshot = r.range(6, 20);
      this.api.oneShot();
    }
    // No invented tactical calls at phantom actors. Suitable isolated distant
    // human activity is still a source gap; silence is preferable to wrong speech.
  }
}
