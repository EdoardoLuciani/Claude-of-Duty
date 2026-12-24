# Painted market supply artwork

One offline illustration, `public/images/market/armour.webp`, mapped with alt text in
`src/ui/market-art.ts`. Everything else in the market uses live 3D inspection.

- Model: OpenAI `gpt-image-2.5-sunburst` via the Images Batch API, 1536 × 1024 medium
  quality. `provenance.json` records each prompt, settings, token usage and hashes.
- Optimization (Pillow): RGB, Lanczos resize to 960 × 640, WebP quality 85, method 6. No
  cropping or retouching.
- The image is bundled locally; the game never calls an image service. Generation
  scripts and credentials are not in the repo.

New items should follow the existing prompts: painted three-quarter view, isolated
silhouette, ivory/olive/ochre palette on charcoal, and no lettering, logos or people.
Depict exactly what the purchase gives, review at panel size, optimize with the same
settings, and update provenance and alt text.
