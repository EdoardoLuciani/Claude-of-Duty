# Squad lab

Offline training for enemy squads that learn their own tactics by fighting a player who learns
too. CI does not run it. The game's soldiers follow the trained `brains.bin` here.

    bun tools/build-assets.ts                     # the map, if it is not built yet
    bun tools/squad-lab.ts train --millions 20    # decisions; writes .cache/squad-lab/brains.bin
    bun tools/squad-lab.ts eval --brains .cache/squad-lab/brains.bin --floor W5
    bun tools/squad-lab.ts replay --brains .cache/squad-lab/brains.bin --floor W5@7m,E1@7m

`train --resume tools/squad-lab/brains.bin` continues from the shipped brain. To try another in the
game, copy it over that file and run `bun tools/build-assets.ts`. `eval` repeats identical starts on
every floor the player could hold; run it once per `--floor` to spread the work. `replay` writes a
page that plays fights back.

Soldiers here run the game's own rules, listed in [ARCHITECTURE.md](../../ARCHITECTURE.md), so a
change to one changes both. Retrain after it: the network only knows the fights it was trained on.
`fight.ts` keeps only what the game leaves to physics and animation, such as walking, sight lines
and hits, and the player.

- `fight.ts` is the fight: one to six soldiers against a player whose health, armour and aim
  follow recorded games. The goal is to kill the player, stay alive and not take forever. Nothing
  groups the soldiers and no option names a building or tactic: any teamwork is learned. Most fights
  start as waves do, with soldiers who know nothing, and the others with a shot from the player.
  The player sees and hears by the soldiers' rules, draws any of the game's guns, and throws
  grenades and missiles. Only the outcome estimate used in training sees what the player carries:
  soldiers fight the same whatever the gun.
- `train.ts` trains both sides with PPO on every core, using `learn.ts`.
- `net.c` is the network's maths for training, which `learn.ts` compiles for this machine on first use,
  so training needs a C compiler (`cc`). The game runs the same network in TypeScript
  (`src/ai/squad-policy.ts`); a test keeps the two in step.

The inner loops of `src/ai/squad-policy.ts` are shaped for the JavaScript engine: 64-bit arrays, one
per row, and no branches. Measure before tidying them.
