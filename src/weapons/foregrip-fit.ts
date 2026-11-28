import transitions from '../../tools/blender/foregrips/dd-vertical-transitions.json' with { type: 'json' };
import fits from '../../tools/blender/foregrips/fit-review.json' with { type: 'json' };

export type ForegripFit = Pick<
  typeof fits.m4.dd_vertical,
  'slot' | 'inset' | 'position' | 'quaternion' | 'pose' | 'clips'
> & {
  transition: {
    peelOffset?: number[];
    bow?: number[];
    returnLead?: Partial<Record<string, number>>;
    clips: Partial<Record<string, number[]>>;
  };
};

/** The same calibration and clip data used by the Blender clearance review. */
function verticalFit(model: keyof typeof transitions.weapons): ForegripFit {
  const fit = fits[model].dd_vertical;
  if ('poseFrom' in fit && fit.poseFrom !== 'm4')
    throw new Error(`[weapons] unknown foregrip pose source: ${fit.poseFrom}`);
  return {
    ...('poseFrom' in fit ? { ...fits.m4.dd_vertical, ...fit } : fit),
    transition: transitions.weapons[model],
  };
}

export const DD_VERTICAL_FITS = {
  rifle: verticalFit('m4'),
  shotgun: verticalFit('m590'),
  lmg: verticalFit('evolys'),
  mcx: verticalFit('mcx'),
  smg: verticalFit('mpx'),
  sniper: verticalFit('ax338'),
};
