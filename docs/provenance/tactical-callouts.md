# Tactical callouts

36 recordings: four voices (Orus, Algenib, Alnilam, Iapetus) × three takes × contact,
reload and grenade intents. Final combat-mix approval still needs human listening.
`src/audio/callouts.ts` owns URLs, casting (actor ID mod 4) and routing.

## Masters and processing

Generated with OpenRouter `google/gemini-3.8-flash-tts` from original scripts with stock
voices (no cloning). No speech service or credentials ship. Pristine WAVs are backed up
under `~/Music/Claude-of-Duty/tactical-callouts/raw/`; Opus cannot reconstruct them.
`src/audio/samples/callouts/provenance.json` records lines, voices, generation IDs, hashes,
crops and the exact filters.

Recook from the archived WAVs: trim around activity, 80 Hz high-pass, compression plus
parallel band-limited grit, −22 dBFS active RMS under a −3 dBFS ceiling, short fades, then
mono 48 kHz Opus at 96 kbps VBR with no metadata. Use each take's recorded filters for exact
settings.

## Rights

[Voices](https://ai.google.dev/gemini-api/docs/speech-generation#voices) ·
[model terms](https://ai.google.dev/gemini-api/terms) ·
[API terms](https://developers.google.com/terms) ·
[OpenRouter terms](https://openrouter.ai/terms). Google disclaims ownership of generated
content, but no exclusive copyright or third-party clearance is guaranteed. Public or
commercial distribution needs a rights review.
