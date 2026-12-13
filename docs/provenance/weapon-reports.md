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
recorded per output. Apply only −3 dB gain and 1 ms / 80 ms fades:

```sh
ffmpeg -ss "$START" -i "$SOURCE" -t "$DURATION" \
  -af "volume=-3dB,afade=t=in:st=0:d=0.001,afade=t=out:st=$FADE_START:d=0.08" \
  -ar 48000 -c:a pcm_f32le "$MASTER"   # FADE_START = DURATION - 0.08
ffmpeg -i "$MASTER" -map_metadata -1 -c:a libopus -b:a 192k \
  -vbr on -application audio -fflags +bitexact "$OUTPUT.opus"
```

No normalization, EQ, compression or layering. After an edit, update
`samples/reference.json` and `REPORT_DISTANT_MATCH` in `src/audio/weapons.ts` (the RMS ratio
of close to distant mono energy), and check that every take decodes unclipped with its full
tail.

`src/audio/weapons.ts` picks the suppressed or unsuppressed bank from each shot's effective
definition; unknown identities stay silent rather than borrowing another bank.
