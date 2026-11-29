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

/** Whole grooves, or grooves plus a lug float: the locating rib pushed toward the forward
 * face of its wider groove, as when a module is seated forward before tightening. */
type RailSlot = number | { grooves: number; lugFloat: number };

/** How far forward of the weapon's `MOUNT_<slot>` an attachment's `SOCKET_mount` (or optic
 * `MOUNT_base`) seats, in metres; the Blender fit checks read the same table. */
export function railOffset(weapon: WeaponId, id: string): number {
  const fitted: Partial<Record<string, RailSlot>> = slots[FIT_MODELS[weapon]];
  const slot = fitted[id] ?? 0;
  return typeof slot === 'number'
    ? slot * PICATINNY_PITCH
    : slot.grooves * PICATINNY_PITCH + slot.lugFloat;
}
