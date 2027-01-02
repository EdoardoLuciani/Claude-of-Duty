/** Copy the soldiers' trained network out of tools/squad-lab/brains.bin for the game. */
import { writeAtomic } from './lib/write-atomic.ts';
import { readBrains, SHIPPED } from './squad-lab/brains.ts';
import { SQUAD } from './squad-lab/fight.ts';

const weights = Float32Array.from(readBrains(SHIPPED)[SQUAD]);
writeAtomic('public/models/squads/brain.bin', new Uint8Array(weights.buffer));
