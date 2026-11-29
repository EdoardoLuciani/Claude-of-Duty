import { hasOwn } from '../core/guards.ts';
import fits from './authored/foregrips/fit-review.json' with { type: 'json' };
import transitions from './authored/foregrips/transitions.json' with { type: 'json' };
import type { WeaponId } from './defs.ts';
import { FIT_MODELS } from './rail-slots.ts';

// Defined beside the fit data, not the catalog, so `defs.ts` can build fits without an import cycle.
export const FOREGRIP_IDS = ['dd_vertical', 'afg2'] as const;
export type ForegripId = (typeof FOREGRIP_IDS)[number];

export type ForegripFit = Pick<
  typeof fits.m4.dd_vertical,
  'position' | 'quaternion' | 'pose' | 'clips'
> & {
  transition: {
    peelOffset: number[];
    peelRotation?: number[];
    bow: number[];
    peelPhase: number;
    openFingers: number;
    openThumbTip: number;
    returnLeadCap: number;
    returnLead?: Partial<Record<string, number>>;
    /** Release, clear, resume and reseat times in authored clip seconds. */
    clips: Partial<Record<string, number[]>>;
  };
};

type FitModel = keyof typeof fits;
/** Weapons whose Blender model has reviewed foregrip seats. */
type GripWeapon = {
  [K in WeaponId]: (typeof FIT_MODELS)[K] extends FitModel ? K : never;
}[WeaponId];

function isFitModel(value: string): value is FitModel {
  return hasOwn(fits, value);
}

/** The Blender clearance review asserts the same ordering before it keys a transition. */
function checkedTimings(label: string, clips: ForegripFit['transition']['clips']): void {
  for (const [clip, times = []] of Object.entries(clips)) {
    const [start = NaN, clear = NaN, resume = NaN, seated = NaN] = times;
    if (times.length !== 4 || !(start >= 0 && start < clear && clear <= resume && resume < seated))
      throw new Error(
        `[weapons] invalid ${label} ${clip} release timing: ${JSON.stringify(times)}`
      );
  }
}

/** A seat inherits the `poseFrom` model's seat and pose, as in the Blender clearance review. */
function foregripSeat(model: FitModel, id: ForegripId): Omit<ForegripFit, 'transition'> {
  const own = fits[model][id];
  if (!('poseFrom' in own)) return own;
  if (!isFitModel(own.poseFrom))
    throw new Error(`[weapons] unknown foregrip pose source: ${own.poseFrom}`);
  return { ...foregripSeat(own.poseFrom, id), ...own };
}

/** The same calibration and clip data used by the Blender clearance review. */
function foregripFit(model: FitModel, id: ForegripId): ForegripFit {
  const { weapons, ...motion } = transitions[id];
  const transition = { ...motion, ...weapons[model] };
  checkedTimings(`${model} ${id}`, transition.clips);
  return { ...foregripSeat(model, id), transition };
}

/** Every grip's verified fit for a weapon with an authored `MOUNT_foregrip`. */
export function foregripFits(weapon: GripWeapon): Partial<Record<ForegripId, ForegripFit>> {
  const model = FIT_MODELS[weapon];
  return Object.fromEntries(
    FOREGRIP_IDS.map((id): [ForegripId, ForegripFit] => [id, foregripFit(model, id)])
  );
}
