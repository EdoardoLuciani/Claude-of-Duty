import { hasOwn } from '../core/guards.ts';
import type { ForegripId } from './attachment-rules.ts';
import fits from './authored/foregrips/fit-review.json' with { type: 'json' };
import transitions from './authored/foregrips/transitions.json' with { type: 'json' };

export type ForegripFit = Pick<
  typeof fits.m4.dd_vertical,
  'position' | 'quaternion' | 'pose' | 'clips'
> & {
  transition: {
    peelOffset: number[];
    peelRotation: number[];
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

function isFitModel(value: string): value is FitModel {
  return hasOwn(fits, value);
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
  return { ...foregripSeat(model, id), transition: { ...motion, ...weapons[model] } };
}

/** Every grip's verified fit for a weapon model with an authored `MOUNT_foregrip`. */
export function foregripFits(model: FitModel): Record<ForegripId, ForegripFit> {
  return { dd_vertical: foregripFit(model, 'dd_vertical'), afg2: foregripFit(model, 'afg2') };
}
