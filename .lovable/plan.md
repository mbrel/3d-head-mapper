## Problem

Three region patches render incorrectly because their quads project along an axis that the head surface barely faces:

- **crown** — the quad sits at `yAbove = yTop + 0.10*H` (above the head) and casts rays straight down (`normal = +Y`). Rays originate at `yAbove + 3` and travel down through the entire head, so many samples hit the face/jaw/neck instead of the top of the skull, producing a patch that drapes down the front.
- **back_head** — the quad is a full-width rectangle at `zBackPlane = -1.2*W`, but its horizontal extent (`±0.34*W`) is wider than the actual back of the skull at the top band. Rays that miss the mesh fall back to the flat planar position at `z = -1.2*W`, leaving a floating rectangular slab detached from the head behind it.
- **right_neck** — `side = -1` builds the quad with `x ∈ [-0.32*W, -0.05*W]`, but the vertex order `(p0..p3)` ends up wound backwards vs. the left side (p0 is now the right-most, top-left corner assumption breaks). The interpolation `lerp(p0,p3)` then walks vertically on one edge and diagonally on the other, so the grid is skewed/inverted and the resulting patch is twisted or invisible.

## Fix (only these three regions)

Only `buildRegionPatches` in `src/components/Head3D.tsx` changes. No other file, no other region, no changes to colours, hit logic, IDs, camera, or sizes.

1. **crown**: shrink the top cap and cast rays from directly above each sample, keeping the current footprint centred on the crown.
   - Reduce quad extent from `±0.32*W` (x) / `±0.30*W` (z) to `±0.22*W` / `±0.22*W` so it stays on the actual top of the skull.
   - Keep `normal = +Y`, `yAbove = yTop + 0.10*H`. The projection code already casts along `-normal` from `planar + normal*3`, which is correct; the shrunk footprint stops rays from reaching the face.

2. **back_head**: place the quad on a plane that hugs the back of the skull, and narrow it so every sample actually hits the mesh.
   - Change quad extent from `x ∈ ±0.34*W`, `y ∈ [yJawTop, yCrownBot]` at `z = -1.2*W` to `x ∈ ±0.26*W`, `y ∈ [yJawTop + 0.02*H, yCrownBot - 0.02*H]` at `z = -0.6*W` (still behind the head, close enough that back-projected rays hit the cranium).
   - Keep vertex winding and `normal = (0,0,-1)`.

3. **right_neck**: rewrite the quad's four corners so the winding matches the left side after mirroring.
   - For `side = -1`, build the quad from mirrored corners of the left quad rather than reusing the same `(p0..p3)` template with a signed `x`. Concretely, when `side = -1`, swap the two x-values so `p0/p3` remain the inner (near-centre) edge and `p1/p2` remain the outer edge, preserving CCW winding as seen from `+Z`.
   - Keep the same y-range, z-plane, and outward-tilted normal.

## Verification

- Rotate the head in the preview and confirm crown is a clean cap on top, back_head is a clean patch on the rear cranium, and right_neck mirrors left_neck exactly.
- Confirm no other region moved, resized, or changed hover/selected behaviour.
- Confirm no changes outside `buildRegionPatches`.
