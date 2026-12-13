# Painted market supply artwork

Five offline illustrations in `public/images/market/{ammo,bandage,armour,grenade,carpet}.webp`,
mapped with alt text in `src/ui/market-art.ts`. Weapons use live 3D inspection instead.

- Model: OpenAI `gpt-image-2.5-sunburst` via the Images Batch API, 1536 × 1024 medium
  quality. `provenance.json` records each prompt, settings, token usage and hashes.
- Optimization (Pillow): RGB, Lanczos resize to 960 × 640, WebP quality 85, method 6. No
  cropping or retouching.
- The images are bundled locally; the game never calls an image service. Generation
  scripts and credentials are not in the repo.

New items should follow the existing prompts: painted three-quarter view, isolated
silhouette, ivory/olive/ochre palette on charcoal, and no lettering, logos or people.
Abilities may show an action scene (Carpet Bomb shows the twin-prop bomber from
`src/radio/index.ts` over a line of blasts). Depict exactly what the purchase gives, review
at panel size, optimize with the same settings, and update provenance and alt text.
