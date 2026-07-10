# Precise surface regions with visible outlines

## Goal

Keep the current head model and visuals untouched. Replace the current region hit-volumes with 9 precise surface patches carved out of the actual head mesh, each with a thin outline that curves with the surface and rotates with the head. The visible outlined patch and the click target are the exact same geometry.

## Scope

Only `src/components/Head3D.tsx` changes. No asset changes, no model swap, no changes to `paintRegions` region IDs, no changes to camera/OrbitControls/colours/layout.

## Changes

1. **Keep the existing `useHeadGeometry()`, `buildHead()`, and the loaded GLB exactly as they are.** The visible head (`built.full` mesh + `EdgesGeometry` contour lines) stays untouched.

2. **Tighten `paintRegions` so each region is a clean anatomical patch** (no changes to region IDs). Adjust the current thresholds so:
   - **Forehead**: front-facing (`nFront > 0.6`), between brow and hairline, `|x| < W*0.42`, `z > W*0.15` — excludes nose bridge via `|x| > W*0.05 || cy > yBrow + H*0.03`.
   - **Left/right temple**: side-facing, between outer-eye and hairline, `|x| ∈ [W*0.48, W*0.75]`, in front of ear band.
   - **Left/right jaw**: `nFront > 0.4`, `cy ∈ [yChin+H*0.02, yJawTop]`, `|x| ∈ [W*0.20, W*0.70]`, `z > -W*0.05` — excludes chin centre (`|x| > W*0.12`) and lips (`cy < yMouth - H*0.02`).
   - **Left/right neck**: `cy < yChin - H*0.01`, side-facing (`nSide > 0.35`), excludes underside of jaw (`nUp > -0.3`), excludes back centre (`|x| > W*0.10 || cz > -W*0.20`), and stops at the neck base (`cy > yBot + H*0.05`) so it never reaches shoulders/chest.
   - **Crown**: `nUp > 0.55` AND `cy > yTop - H*0.22` — top scalp cap only.
   - **Back of head**: `cz < -W*0.15`, `cy > yChin`, `nFront < -0.2`, excludes crown and neck.
   - **Every region**: add a small **anatomical gap** by requiring each triangle to sit at least ~2–3% of head height away from the neighbouring region's threshold (e.g. forehead stops at `yHairline - H*0.015`, crown starts at `yHairline + H*0.015`). This produces the visible seams the user asked for.
   - Ears explicitly excluded from every bucket (already done).

3. **Add a per-region outline geometry.** For each region's `BufferGeometry`, build an `EdgesGeometry(regionGeom, 60)` — a high threshold-angle collapses interior triangle edges and leaves only the boundary loop of the patch. Store as `built.regionEdges: Record<HeadRegionId, THREE.BufferGeometry | null>`.

4. **Render outlines in `HeadMesh`.** For each region, render a `<lineSegments geometry={regionEdges[id]}>` with `lineBasicMaterial` using `tokens.lineStrong`, `transparent`, `opacity 0.9`, `depthTest`, `polygonOffset` so it sits just above the head surface and rotates with the group. Always visible (before selection).

5. **Region fill behaviour (unchanged interior):** the existing `RegionMesh` already renders each patch with `opacity: 0` when unselected and pulses the blue when selected. Keep it. Just make sure the fill mesh and the outline mesh use the SAME `built.regions[id]` geometry so click hit-area == visible patch exactly.

6. **Selection visual**: unchanged — soft blue pulse fill; outline stays visible on top.

## Technical notes

- `EdgesGeometry(geom, 60)` on a non-indexed patch works because triangles inside the patch share edges (angle ≈ small on a smooth mesh) and only the perimeter edges are unshared → outline is the boundary. If the mesh is too faceted and interior edges leak through, fall back to computing the boundary from the half-edge count: any edge that appears in exactly one triangle of the patch is a boundary edge. Implement a small helper `boundaryEdges(geom)` returning a `BufferGeometry` of `LineSegments`-ready positions.
- Outlines get `renderOrder = 3` and `polygonOffsetFactor = -3` so they're never z-fought by the base head or the pulse fill.
- Anatomical gaps are produced purely in `paintRegions` thresholds; no post-processing shrink needed.
- No changes to `Head3D`, `OrbitControls`, camera, tokens, or `HeadRegionId`.

## Verification

- Playwright at 1280×1800: screenshot front, 3⁄4, side, back. Confirm 9 thin outline loops visible on the head before any click, seams between neighbours, no outline crossing into nose / hair / shoulders / chest.
- Click each sidebar region → the same outlined patch pulses blue; outline still visible.
- Rotate the head → outlines follow the surface.
