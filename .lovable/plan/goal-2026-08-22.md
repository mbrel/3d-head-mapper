## Goal
Make the Active "Fog" cheaper to render without changing a single visual aspect of it (same noise field, same motion, same colors, same regions).

## Where the cost actually is (confirmed by reading the shader)
In `src/components/Head3D.tsx`, `PainPatchMesh`'s fragment shader:

- `fogHeightRaw` runs ~9 `valueNoise` calls (cell phase + 2 warp + 2 warp2 + 4 octaves).
- `fogHeight` calls `fogHeightRaw` **9 times** (isotropic 8-tap blur + center).
- `main()` calls `fogHeight` **5 times** (center + 4 gradient taps for the fake normal).

That is ~45 `fogHeightRaw` = **~400 noise evaluations per pixel per frame**, for every pixel of the decal mesh.

Two multipliers make it worse, and both are confirmed in the code:

1. **The fog math runs for every variant.** The shader is branchless: `uCurrent` is only used in `mix()` calls near the end (lines ~1809, 1906, 1940), so Diffusion, Breathing and Swell pay the full fog cost and then multiply it by zero.
2. **The fog math runs outside the visible contour.** The decal mesh is deliberately oversized (projector box extends well past the contour), and the mask (`uMask`) is only applied after all the fog work is done — so fully transparent pixels still evaluate ~400 noises.

## Changes (no pixel changes)

1. **Early-out on the mask.** Sample `uMask` at the top of `main()` and, when the resulting coverage is ~0, `discard` before any fog/noise work. Pixels that were already fully transparent stay fully transparent.

2. **Skip the fog block when `uCurrent < 0.5`.** Wrap the fog computation (`fogHeight`/gradient/density/color, lines ~1842-1940) in a uniform branch and feed neutral values into the existing `mix()` calls in the non-fog case. `uCurrent` is a uniform, so the branch is coherent across every pixel — free on GPU, and mathematically identical because those terms are already multiplied out by `mix(..., uCurrent)`.

3. **Share taps between the blur and the gradient.** The 5 `fogHeight` calls each re-evaluate their own 9-point stencil, and those stencils overlap. Align `fogEps` to the blur lattice and compute the union of the raw samples once (~25 taps instead of 45), reusing them for both the blurred center value and the two finite differences. Same weights, same result, ~45% fewer noise evaluations.

4. **Hoist the constant parts of the noise chain.** `cellPhase` and the two warp fields are recomputed per tap even though several taps share input terms; compute the per-pixel invariants once outside the tap loop.

## Optional (only if the above isn't enough) — flag before doing
Bake the fog height field into a small offscreen render target (e.g. 256x256) once per frame and sample it in the decal shader instead of evaluating noise per screen pixel. This decouples cost from screen resolution and from the number of selected regions entirely. It is visually near-identical but not bit-identical (bilinear sampling of a baked field), so it is listed as a separate step rather than folded into the above.

## Not doing
- Lowering `dpr` (currently `[1, 2]`) — that changes how crisp everything looks, not just the fog.
- Reducing octaves, blur taps, or animation rate — those change the effect.

## Verification
Capture the Active tab with several regions selected before and after, on the same frame time (`uTime` pinned), and diff the images to confirm no visible change; then compare frame timings with all 9 regions selected.
