import angled from '../../tools/blender/foregrips/afg2-transitions.json' with { type: 'json' };
import vertical from '../../tools/blender/foregrips/dd-vertical-transitions.json' with { type: 'json' };
import fits from '../../tools/blender/foregrips/fit-review.json' with { type: 'json' };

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
    clips: Partial<Record<string, number[]>>;
  };
};

const { weapons: verticalTimings, ...verticalMotion } = vertical;
const { weapons: angledTimings, ...angledMotion } = angled;

/** The same calibration and clip data used by the Blender clearance review. */
function verticalFit(model: keyof typeof verticalTimings): ForegripFit {
  const fit = fits[model].dd_vertical;
  if ('poseFrom' in fit && fit.poseFrom !== 'm4')
    throw new Error(`[weapons] unknown foregrip pose source: ${fit.poseFrom}`);
  return {
    ...('poseFrom' in fit ? { ...fits.m4.dd_vertical, ...fit } : fit),
    transition: { ...verticalMotion, ...verticalTimings[model] },
  };
}

function angledFit(model: keyof typeof angledTimings): ForegripFit {
  return { ...fits[model].afg2, transition: { ...angledMotion, ...angledTimings[model] } };
}

export const AFG2_FITS = {
  rifle: angledFit('m4'),
  shotgun: angledFit('m590'),
  lmg: angledFit('evolys'),
  mcx: angledFit('mcx'),
  smg: angledFit('mpx'),
  sniper: angledFit('ax338'),
};

export const DD_VERTICAL_FITS = {
  rifle: verticalFit('m4'),
  shotgun: verticalFit('m590'),
  lmg: verticalFit('evolys'),
  mcx: verticalFit('mcx'),
  smg: verticalFit('mpx'),
  sniper: verticalFit('ax338'),
};
