# Weapon report banks

Edited derivatives live in `public/audio/samples/`. The owner confirmed the rights and
approved publishing these edits; library masters and the ISO stay private. This does not
clear unrelated samples or raw-library redistribution.

`src/audio/samples/weapon-reports-provenance.json` records donor models, calibre
compromises, source hashes, ISO member paths, crop times and output hashes. Neither MCX
donor bank is verified .300 BLK (both are 5.56 NATO). Odd source filenames are kept
verbatim for recovery.

## Recovery

Extract the source from the private Tactical Guns Designed WAVs or
`Silencers - Construction Kits.iso` (`7z x -so "$ISO" "$MEMBER" > "$SOURCE"`) and check its
SHA256. Each bank uses the first three close and first two distant shots; exact crops are
recorded per output:

```sh
ffmpeg -ss "$START" -i "$SOURCE" -t "$DURATION" \
  -af "volume=-3dB,afade=t=in:st=0:d=0.001,afade=t=out:st=$FADE_START:d=0.08" \
  -ar 48000 -c:a pcm_f32le "$MASTER"   # FADE_START = DURATION - 0.08
ffmpeg -i "$MASTER" -map_metadata -1 -c:a libopus -b:a 192k \
  -vbr on -application audio -fflags +bitexact "$OUTPUT.opus"
```

Apply nothing else. After an edit, update
`samples/reference.json` and `REPORT_DISTANT_MATCH` in `src/audio/weapons.ts` (`sqrt(mean close energy / mean distant energy)`, where a take's energy is
`sum(mean(channels)^2) / sampleRate` over the whole edited master), and check that every take decodes unclipped with its full
tail.
