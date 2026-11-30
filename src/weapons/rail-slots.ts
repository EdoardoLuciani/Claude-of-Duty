import slots from './authored/rail-slots.json' with { type: 'json' };
import type { WeaponId } from './defs.ts';

/** MIL-STD-1913 groove pitch (tools/blender/picatinny.py): one rail slot. */
const PICATINNY_PITCH = 0.394 * 0.0254;

/** Each weapon's Blender source model, which keys the fit data shared with the Blender checks. */
export const FIT_MODELS = {
  rifle: 'm4',
  shotgun: 'm590',
  lmg: 'evolys',
  mcx: 'mcx',
  smg: 'mpx',
  sniper: 'ax338',
  pistol: 'p320',
} as const satisfies Record<WeaponId, keyof typeof slots>;

/** How far forward of the weapon's `MOUNT_<slot>` an attachment's `SOCKET_mount` (or optic
 * `MOUNT_base`) seats: whole grooves, in metres. The Blender fit checks read the same table. */
export function railOffset(weapon: WeaponId, id: string): number {
  const grooves: Partial<Record<string, number>> = slots[FIT_MODELS[weapon]];
  return (grooves[id] ?? 0) * PICATINNY_PITCH;
}
