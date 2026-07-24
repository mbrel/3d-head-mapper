## Problem

The head reads as warm cream/beige (yellow-tinted) while the reference egg is a nearly-neutral cool off-white with only the faintest warm hint. The mismatch comes from three compounding warm tints layered on top of an already-warm surface color:

1. `--surface` is `#e8e4de` — warmer than the egg's actual midtone.
2. The scene lights (`hemisphereLight`, `directionalLight`) and `Environment` background are warm (`#fffaf0`, `#fff7ea`, `#fff8ea`).
3. Material `sheenColor` / `specularColor` are warm ivory (`#fbf6ee`).
4. The page background gradient ends in `#F5EFE1` (warm), which makes the head look even warmer by contrast.

Re-sampling the egg reference more carefully: the body sits around `#EDEBE6` in the lit midtone, `#F2F0EC` on the highlight, and shadows fall to a neutral `#C8C4BE` — essentially a warm-gray porcelain, not a cream.

## Changes (visual only, `src/components/Head3D.tsx` + `src/styles.css`)

1. **Surface color** — shift `--surface` from `#e8e4de` to `#ecebe6` (near-neutral warm gray, matching egg midtone).
2. **Lighting neutralization** — change hemisphere/key/environment colors from warm ivory to near-neutral daylight (`#ffffff` key, `#f8f8f6` hemisphere sky, `#eeece8` ground). Removes the yellow cast the lights are baking in.
3. **Specular/sheen** — set `specularColor` and `sheenColor` to a neutral `#f6f5f2` so highlights don't push warm.
4. **Tone mapping exposure** — nudge exposure from 1.05 → 1.0 so the whole model doesn't sit at the warm-bright end.
5. Leave roughness / clearcoat / geometry / region system untouched — the volume shading is already right; only the hue is off.

Result target: head reads as the same near-neutral porcelain as the egg, with volume coming from tonal falloff, not from warm color.
