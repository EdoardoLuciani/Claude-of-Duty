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

type FitModel = keyof typeof fits;
type ForegripFits = { dd_vertical: ForegripFit; afg2: ForegripFit };

const { weapons: verticalTimings, ...verticalMotion } = vertical;
const { weapons: angledTimings, ...angledMotion } = angled;

/** The Blender clearance review asserts the same ordering before it keys a transition. */
function checkedTransition(
  label: string,
  transition: ForegripFit['transition']
): ForegripFit['transition'] {
  for (const [clip, times = []] of Object.entries(transition.clips)) {
    const [start = NaN, clear = NaN, resume = NaN, seated = NaN] = times;
    if (times.length !== 4 || !(start >= 0 && start < clear && clear <= resume && resume < seated))
      throw new Error(
        `[weapons] invalid ${label} ${clip} release timing: ${JSON.stringify(times)}`
      );
  }
  return transition;
}

/** The same calibration and clip data used by the Blender clearance review. */
function foregripFits(model: FitModel): ForegripFits {
  const seated = fits[model].dd_vertical;
  if ('poseFrom' in seated && seated.poseFrom !== 'm4')
    throw new Error(`[weapons] unknown foregrip pose source: ${seated.poseFrom}`);
  return {
    dd_vertical: {
      ...('poseFrom' in seated ? { ...fits.m4.dd_vertical, ...seated } : seated),
      transition: checkedTransition(`${model} dd_vertical`, {
        ...verticalMotion,
        ...verticalTimings[model],
      }),
    },
    afg2: {
      ...fits[model].afg2,
      transition: checkedTransition(`${model} afg2`, {
        ...angledMotion,
        ...angledTimings[model],
      }),
    },
  };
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
