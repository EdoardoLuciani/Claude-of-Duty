# Squad lab

Offline training for enemy squads that learn their own tactics by fighting a player who learns
too. CI does not run it. The game follows the trained `brains.bin` here with `?squads=learned`.

    bun tools/export-squad-arena.ts       # real map -> .cache/squad-lab
    cd tools/squad-lab && cargo build --release && cd ../..
    LAB=.cache/squad-lab/target/release/squad-lab
    $LAB train --millions 20 --threads 10  # decisions; writes brains.bin
    $LAB eval --floor W5 --moods          # identical starts, repeated; --soldiers 9 for more
    $LAB replay --floor W5@6m,E1@6m       # writes replays.html
    bun tools/export-squad-arena.ts --game .cache/squad-lab/brains.bin  # try it in the game

Build inside the crate folder, so Cargo picks up its CPU settings. `--resume
tools/squad-lab/brains.bin` continues from the shipped brain; copy a better one over it.

- `sim.rs` is the fight: one to six soldiers against a player whose health, armour and aim
  follow recorded games. Soldiers share one belief about where the player is, built only from
  what they have seen and heard. Nothing groups them: any teamwork is learned. About once a
  second a soldier picks one of some 20 sampled options (stay, run, sneak, grenade), each with a
  way to shoot (hold fire, aimed shots, bursts, spray), described by danger, view, teammates and
  past deaths. Options never name a building or tactic.
  Soldiers are deadly once still and wild on the run. A near miss does not spoil their aim, but
  spotting the player, coming under fire or a grenade landing beside them makes them choose again
  at once.
  The player draws any of the game's guns, with the pace, damage and reach they have in recorded
  games, and throws cooked grenades at footsteps and round corners and missiles on open ground.
  Blasts use the game's numbers. What the player carries never depends on the number of soldiers,
  and only the outcome estimate used in training sees it: soldiers fight the same whatever the gun.
- Spread, recoil and the ways to shoot repeat `COMBAT` and `LEARNED_FIRE` in
  `src/ai/tuning.ts`. Change both together, then retrain.
- `train.rs` trains both sides with PPO. A soldier's temperament (`Mood`) sets how much losses and
  time cost it; `--novelty` pays for approaches not used much lately.
- `src/ai/squad-brain.ts` describes situations and options to the network exactly as
  `Sim::think` does. Change both together, then retrain.
- `scripted.rs` approximates the current game AI for comparison; it is not the shipped code.
