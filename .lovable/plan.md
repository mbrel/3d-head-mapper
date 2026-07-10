## Goal

Get rid of the sawtooth / spiky perimeters on every region without changing anatomy, colours, states, camera or interaction. Only the code that produces each region's shape (its perimeter geometry) changes.

## Root cause

Today each region's mesh is built in `paintRegions()` in `src/components/Head3D.tsx` by keeping every head triangle whose centroid falls inside an anatomical rule box. The perimeter of that set is whatever the underlying head triangulation happens to be, so the visible fill and hover/selected outline inherit the mesh's sawtooth, spikes and zigzags. `regionEdges` (which used to draw those jagged outlines as lines) is already unused, so the jaggedness the user sees is the fill's silhouette itself, not a separate line overlay.

## Fix — replace per-region geometry with a clean polygonal patch

Change ONLY the region geometry builder. Nothing else in the file is touched.

1. Keep the current anatomical rules exactly as-is. Use them to compute, per region, the same axis-aligned footprint in head-local space they already imply:
   - horizontal band `[yLo, yHi]`
   - lateral band `[xLo, xHi]` (mirrored for left/right)
   - front/back band `[zLo, zHi]`
   No thresholds move; the footprint is what the current rules already carve out.

2. For each region, define a small, intentional polygon in the natural 2D plane for that region (a handful of vertices — 4 to 6):
   - forehead, back_head, crown → rectangle / trapezoid in the (x, y) plane
   - left/right temple → trapezoid in the (x, y) plane, angled front edge
   - left/right jaw → trapezoid in the (x, y) plane, diagonal lower-front edge
   - left/right neck → rectangle in the (x, y) plane
   Vertex count per region is fixed and small; no vertex is derived from the head triangulation, so no sawteeth are possible.

3. Tessellate each polygon into a small fan/strip of triangles (still just a few triangles per region) and project every vertex onto the actual head surface by raycasting from outside the head toward the head centre through the vertex (the same technique `boundaryEdges` already uses via THREE.Raycaster). Vertices that miss the mesh fall back to their planar position — none of the current regions have that case because the footprints sit on the head.

4. Return this projected polygonal patch as `regions[id]`. Because the polygon covers the same footprint the old triangle bucket covered, the hit area, hover highlight and selected fill stay in exactly the same anatomical location and cover the same footprint — just with clean straight edges instead of a sawtooth silhouette.

5. Drop `regionEdges` and `boundaryEdges` entirely. They are already not rendered, and once regions are polygonal, no separate outline is needed.

## Files touched

- `src/components/Head3D.tsx`
  - Replace `paintRegions()` with the polygonal-patch builder described above.
  - Remove `regionEdges` from `BuiltHead`, from `buildHead()`, from the cleanup effect in `HeadMesh`, and delete the now-unused `boundaryEdges()` helper.
  - Do NOT change: `useHeadGeometry`, the loaded head mesh, `RegionMesh`, colours/opacity/hover/selected/pulse logic, `HEAD_REGION_IDS`, the anatomical thresholds themselves, `HeadMesh` render tree, `<Canvas>`, camera, `OrbitControls`.

## Verification

- Load `/`, confirm each region's fill footprint sits in the same spot as before.
- Select each of the 9 regions and confirm the selected fill has clean straight/diagonal edges and clear corners with no spikes, sawteeth or zigzags.
- Rotate around the head (front, both profiles, top, back) and confirm hit areas still respond in the same places.
