# Fog: from depth-shifted 2D field to a true 3D cloud volume

Fog-only iteration inside `src/components/Head3D.tsx`. The architecture stays exactly as it is: organic mapped region → `makeFogSlabGeometry()` normal-aligned slab → raymarched density, gated by `uCurrent`, masked by `uMask`, depth-tested against the ceramic head. No other variant, material, light, camera, region or UI is touched.

## What is actually there today (confirmed by reading the file)

- `FOG_STEPS = 8` fixed march from the slab's outer face inward, parallax UV offset per step from the `dFdx/dFdy` tangent frame.
- Each step calls `fogSlice(uvS, pt, z * 1.7, sc)`. Inside, depth only enters as `nOff = vec2(zOff*3.7, zOff*-2.9)` — a 2D UV translation of the *same* 2D field. So every slice is the same texture slid sideways: that is exactly the "depth by phase offset" the brief rejects.
- `fogHeightRaw` is 2D: one shared wind direction, a 2D domain warp at 0.018/0.015, four value-noise octaves at 1.6/5/11/21 with weights 0.40/0.32/0.18/0.10, plus a 4-tap blur and a ×1.6 contrast stretch.
- The warp is weak (0.55 of a ±0.5 field) and slow relative to the translation offsets (0.33/0.27/0.45), so translation dominates and internal reforming is barely readable.
- Density is close to uniform: the low-frequency layer carries only 0.40 and is contrast-stretched together with everything else, so there are no large distinct masses.

## The changes

**1. A genuine 3D noise basis (new, Fog-only)**

Add a 3D hash / 3D value noise pair next to the existing 2D ones. The 2D functions stay untouched because Diffusion, Breathing, Swell and the fray/outline math all still call them.

**2. Replace the slice field with a 3D density function**

New `fogDensity3D(vec3 p, float t)` used only by the Fog march:

- Input `p = vec3(uv, z)` where `z` is the slab depth coordinate, scaled so the depth axis has visually comparable feature size to the lateral axes (the slab is thin in world units but should not look like a stack of sheets).
- Animated 3D domain warp: two or three low-frequency 3D noise lookups displacing `p` before the detail octaves read it, evolving on its own slow time axis. Warp amplitude raised well above today's 0.55×2D so the *shape* of the masses changes, not their position.
- Layered 3D value noise with a deliberately top-heavy hierarchy — the low frequency gets the dominant weight so the volume is built out of a few large rounded masses, with mid and fine octaves only breaking up the gradients. Fine detail weight stays small: no grain, no turbulence.
- A soft remap (smoothstep rather than a hard contrast stretch) so dense masses and sparse pockets separate, with broad transitions between them.

**3. Motion is deformation, not translation**

Translation offsets are reduced to a slow residual drift; the perceptible motion comes from the animated warp field and from each octave evolving on its own slightly different time rate. Net apparent speed stays at the current calm pace — the change is in what moves, not how fast. The temporary demo-recording multipliers in the Fog path are folded into the new tuning rather than multiplied again.

**4. Sampling**

`FOG_STEPS` 8 → **16** (lowest value in the requested 16–24 range that resolves the new large-scale structure). Only the Fog loop changes. Per-step cost is kept in budget by having each step call the new 3D field directly instead of the current chain (`fogSlice` → `fogHeight` → 5× `fogHeightRaw` → 4 octaves each, i.e. ~20 noise lookups per step today). The 4-tap blur is dropped in the volumetric path: with 16 depth samples compositing, the march itself provides the smoothing.

**5. What is preserved exactly**

- `uMask` + boundary fraying per slice at the parallax-offset UV — the region contour remains authoritative, nothing spreads laterally.
- The `sin²(πz)` face envelope, so no hard front/back surface.
- Front-to-back over-compositing, normalised so the final accumulated alpha lands in the same subtle range as today. Colour stays the existing `fogBaseColor` / `fogHighlight` pale-blue-to-white mix, driven by the same soft fake lighting (now taken from the 3D field's gradient). No darkening, no added saturation, no added opacity, no added contrast.
- Slab geometry, thickness (0.16 × region radius), normal orientation, `depthTest`, `depthWrite={false}`, polygon offset, render order, per-region `uPhase` desync.

## Files touched

`src/components/Head3D.tsx` only: new 3D noise helpers, a new `fogDensity3D`, the `uCurrent` branch of the fragment shader, and `FOG_STEPS`.

## Verification

Playwright captures of Active → Fog on a curved region (temple) and a flatter one (forehead), at several rotations and several time offsets, compared against the current build and against Diffusion / Breathing / Swell to confirm those are pixel-unchanged. Checks: different cloud structure is visible at different depths, masses visibly merge/separate over a few seconds without the whole field sliding, the footprint still matches the region contour, and no visible slab edge or blob silhouette.
