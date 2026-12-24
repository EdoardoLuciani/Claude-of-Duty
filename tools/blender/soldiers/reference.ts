/** Writes the runtime bind rig the soldier build skins and poses to. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { BORE_DIR, BORE_ORIGIN, GRIP_L, GRIP_R, RIG } from '../../../src/ai/rig.ts';

const { bones } = RIG.createSkeleton();
const rig = {
  names: RIG.names,
  parent: RIG.parent,
  bindPos: RIG.bindPos.map((v): number[] => v.toArray()),
  length: RIG.length,
  worldMatrices: bones.map((bone): number[] => bone.matrixWorld.toArray()),
  gripR: GRIP_R,
  gripL: GRIP_L,
  boreDir: BORE_DIR,
  boreOrigin: BORE_ORIGIN,
};
const directory = process.argv[2];
mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, 'rig.json'), JSON.stringify(rig));
