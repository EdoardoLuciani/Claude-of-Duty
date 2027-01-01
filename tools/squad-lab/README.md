# Squad lab

Offline training for enemy squads that learn their own tactics by fighting a player who learns
too. CI does not run it. The game's soldiers follow the trained `brains.bin` here.

    bun tools/build-assets.ts                     # the map, if it is not built yet
    bun tools/squad-lab.ts train --millions 20    # decisions; writes .cache/squad-lab/brains.bin
    bun tools/squad-lab.ts eval --brains .cache/squad-lab/brains.bin --floor W5
    bun tools/squad-lab.ts replay --brains .cache/squad-lab/brains.bin --floor W5@7m,E1@7m
    bun tools/export-squad-arena.ts .cache/squad-lab/brains.bin    # try it in the game

`train --resume tools/squad-lab/brains.bin` continues from the shipped brain; copy a better one
over it. `eval` repeats identical starts on every floor the player could hold, for the learned
squad and for the hand-written one it replaced; run it once per `--floor` to spread the work.
`replay` writes a page that shows both side by side.

Soldiers here think with the game's code. What they believe (`src/ai/squad-belief.ts`), the
options they weigh (`src/ai/squad-options.ts`), the network (`src/ai/squad-policy.ts`), the map
and the numbers in `src/ai/tuning.ts` are shared, so a change to any of them changes both.
Retrain afterwards: the network only knows the fights it was trained on.

- `fight.ts` is the fight: one to six soldiers against a player whose health, armour and aim
  follow recorded games. Nothing groups the soldiers: any teamwork is learned. Options never name
  a building or tactic.
  Soldiers are deadly once still and wild on the run. A near miss does not spoil their aim, but
  spotting the player, coming under fire or a grenade landing beside them makes them choose again
  at once.
  The player draws any of the game's guns, with the pace, damage and reach they have in recorded
  games, and throws cooked grenades at footsteps and round corners and missiles on open ground.
  What the player carries never depends on the number of soldiers, and only the outcome estimate
  used in training sees it: soldiers fight the same whatever the gun.
- `train.ts` trains both sides with PPO on every core, using `learn.ts`. A soldier's temperament
  (`care` and `haste`) sets how much losses and time cost it; `--novelty` pays for approaches not
  used much lately.
- `script.ts` approximates the hand-written tactics the network replaced, for comparison.

The inner loops of `learn.ts` and `src/ai/squad-policy.ts` are shaped for the JavaScript engine:
64-bit arrays, one per row, and no branches. Measure before tidying them.
