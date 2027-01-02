# Squad lab

Offline training for enemy squads that learn their own tactics by fighting a player who learns
too. CI does not run it. The game's soldiers follow the trained `brains.bin` here.

    bun tools/build-assets.ts                     # the map, if it is not built yet
    bun tools/squad-lab.ts train --millions 20    # decisions; writes .cache/squad-lab/brains.bin
    bun tools/squad-lab.ts eval --brains .cache/squad-lab/brains.bin --floor W5
    bun tools/squad-lab.ts replay --brains .cache/squad-lab/brains.bin --floor W5@7m,E1@7m

`train --resume tools/squad-lab/brains.bin` continues from the shipped brain. To try another in the
game, copy it over that file and run `bun tools/build-assets.ts`. `eval` repeats identical starts on
every floor the player could hold, for the learned squad and for the hand-written one it replaced;
run it once per `--floor` to spread the work. `replay` writes a page that shows both side by side.

Soldiers here run the game's own rules, so a change to any of them changes both:

- `src/ai/sight.ts` and `evidence.ts`: recognising the player, hearing, and which clue counts.
- `src/ai/squad-belief.ts`, `squad-options.ts`, `squad-policy.ts` and `squad-map.ts`: where the
  player may be, what there is to do, the network, and the map.
- `src/ai/squad-mind.ts` and `trigger.ts`: following orders, when to think again, where to look,
  pace, bursts, reloads and spread.
- `src/ai/tuning.ts`: the numbers.

Retrain after changing one: the network only knows the fights it was trained on. `fight.ts` keeps
only what the game leaves to physics and animation, such as walking, sight lines and hits, and the
player.

- `fight.ts` is the fight: one to six soldiers against a player whose health, armour and aim
  follow recorded games. Nothing groups the soldiers: any teamwork is learned. Options never name
  a building or tactic. Most fights start as waves do, with soldiers who know nothing, and the
  others with a shot from the player.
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
