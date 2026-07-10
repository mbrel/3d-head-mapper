## Problem

The uv-space corner bevel I added masks samples on the discrete 18×18 grid. The quarter-circle boundary becomes stair-stepped (sawtooth) because it's cut along axis-aligned cells. That reintroduces exactly the jagged edges the earlier work removed — this time on the corner arcs.

## Fix (only the edge geometry)

Only `quadToSurfacePatch` in `src/components/Head3D.tsx` changes. No other function, region, colour, or behaviour touched.

Replace the "grid + corner mask" tessellation with a **rounded-rectangle polygon triangulation** in uv-space, then project each vertex to the surface with the existing two-sided raycast:

1. Build a smooth rounded-rectangle outline in uv space with radius `r = 0.12`:
   - 4 straight edges between the 4 inset corner points, each sampled at the two endpoints only (straight edges stay perfectly straight).
   - 4 quarter-circle arcs, each sampled with `K = 6` segments (24 arc points total), producing a clean smooth curve at every corner.
2. Also generate an interior grid of sample points for the surface projection to follow the head curvature — the same 18×18 grid, but only keep interior points that lie strictly inside the rounded outline (with a small inset so no interior point sits on the arc).
3. Triangulate: use a constrained fan/earcut from the outline + interior points. Simplest robust approach — for each interior grid cell fully inside the rounded shape emit two triangles as before; along the boundary, stitch interior cells to the nearest outline vertices using a fan, so the visible perimeter is exactly the smooth outline polygon (no stair-step).
4. Project every uv point (outline + interior) to the surface via the existing two-sided raycaster; drop any vertex that misses, and skip triangles referencing a dropped vertex (same safety net).

Net effect:
- Straight edges remain straight (2-vertex edges).
- Corner arcs are smooth polylines (6 segments each) instead of stair-stepped grid cells.
- Footprint, position, size, region IDs, hit logic, colours, and all other regions are unchanged.

## Verification

Rotate the head 360°: every region's perimeter shows straight edges between smoothly curved corners, with no sawtooth artefacts anywhere.
