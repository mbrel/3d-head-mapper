## Scope

Three surgical changes to `src/components/Head3D.tsx`. No other files, no other regions, no changes to colours, IDs, hit logic, camera, or rotation.

## 1. Fix the remaining broken Right neck region

Root cause: the right_neck quad lies on the flat frontal plane at `z = zFrontPlane` (`W * 1.2`), well in front of the head. Rays travel straight back along `-Z` with only a slight `x` tilt. On the right side, samples near the outer edge miss the neck entirely (the neck narrows and curves back) and either hit the far shoulder/jaw or fall back to the flat planar position at `z = W*1.2`, producing the floating strip.

Fix (right_neck only — leave left_neck exactly as it is):
- Move the right_neck quad plane from `z = zFrontPlane` to `z = W * 0.15` (just in front of the actual neck surface, not far out in space).
- Tighten the outer x from `W * 0.32` to `W * 0.22` so every sample lands on the neck.
- Change the projection normal from `(side*0.25, 0, 1)` to a more lateral `(side*0.7, 0, 0.7).normalize()` so rays approach the neck from its right-front side rather than straight back through empty space.
- In `quadToSurfacePatch`, drop grid samples whose ray missed the mesh instead of falling back to the planar point (so no floating polygons remain). Emit only triangles whose three corners all hit the surface. This is a local guard inside the projection helper and does not affect other regions whose quads already sit close to the surface.

## 2. Make the head model opaque

In `HeadMesh`, the silhouette fill mesh uses `opacity={0.12}`. Change it to `opacity={1}` (fully opaque) and keep the current `tokens.base` colour so the light-blue visual style is preserved. Keep `depthWrite` on. Region materials, hover states and selected states are untouched.

## 3. Slightly soften region corners

In `buildRegionPatches` / `quadToSurfacePatch`, add a subtle corner-rounding mask applied to the grid before triangulation:
- For each `(u,v)` grid sample, compute distance to the nearest quad corner in `(u,v)` space.
- Within a small radius `r = 0.12` (12% of the quad edge) of a corner, drop samples that fall outside a quarter-circle of that radius. This clips only the four sharp corners into a subtle rounded bevel, leaving the straight edges intact.
- Triangles are emitted only when all three corners survive the mask, so the resulting patch keeps its polygonal character with softened corner terminations — not organic curves.

Footprint, anatomical position, hit area, selection logic, IDs, and colours are unchanged.

## Verification

- Rotate 360° in the preview: right_neck hugs the right neck surface with no floating strip; head is opaque (no far-side geometry showing through); each region shows subtly rounded corners but straight edges between them.
- Confirm left_neck, crown, back_head, forehead, temples and jaws are visually unchanged.
- Confirm hover and selected pulse still work.
