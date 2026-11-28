import { hasOwn } from '../core/guards.ts';
import type { ForegripId } from './attachment-rules.ts';
import angled from './authored/foregrips/afg2-transitions.json' with { type: 'json' };
import vertical from './authored/foregrips/dd-vertical-transitions.json' with { type: 'json' };
import fits from './authored/foregrips/fit-review.json' with { type: 'json' };

export type ForegripFit = Pick<
  typeof fits.m4.dd_vertical,
  'slot' | 'inset' | 'position' | 'quaternion' | 'pose' | 'clips'
> & {
  /** Fraction of Inspect's authored forward travel recovered in camera space. */
  inspectPullback?: number;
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

const TRANSITIONS = { dd_vertical: vertical, afg2: angled };

function isFitModel(value: string): value is keyof typeof fits {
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
function foregripSeat(model: keyof typeof fits, id: ForegripId): Omit<ForegripFit, 'transition'> {
  const own = fits[model][id];
  if (!('poseFrom' in own)) return own;
  if (!isFitModel(own.poseFrom))
    throw new Error(`[weapons] unknown foregrip pose source: ${own.poseFrom}`);
  return { ...foregripSeat(own.poseFrom, id), ...own };
}

/** The same calibration and clip data used by the Blender clearance review. */
function foregripFit(model: keyof typeof fits, id: ForegripId): ForegripFit {
  const { weapons, ...motion } = TRANSITIONS[id];
  const transition = { ...motion, ...weapons[model] };
  checkedTimings(`${model} ${id}`, transition.clips);
  return { ...foregripSeat(model, id), transition };
}

function foregripFits(model: keyof typeof fits): Record<ForegripId, ForegripFit> {
  return { dd_vertical: foregripFit(model, 'dd_vertical'), afg2: foregripFit(model, 'afg2') };
}

/** Both grips' verified fits for each weapon with an authored `MOUNT_foregrip`. */
export const FOREGRIP_FITS = {
  rifle: foregripFits('m4'),
  shotgun: foregripFits('m590'),
  lmg: foregripFits('evolys'),
  mcx: foregripFits('mcx'),
  smg: foregripFits('mpx'),
  sniper: foregripFits('ax338'),
};
