# Smooth region perimeters + refine visual states

Keep anatomy, region IDs, camera, rotation, click logic, and the loaded head model exactly as they are. Only change how region patches look at their edges and in their default/hover/selected states.

## 1. Smooth the visible perimeter without changing the anatomical footprint

Problem: each region mesh is the raw set of triangles whose centroids fall in the anatomical zone. At the border, some triangles are included and their neighbors are not, so the silhouette is a sawtooth of individual triangle edges.

Fix approach — a soft alpha falloff at the border, computed per-vertex, that is invisible to raycasting:

1. In `paintRegions`, for every region, additionally include a **one-ring of border triangles** — any triangle not in the region but sharing a vertex with an included triangle. These extra triangles are only used for the visual fill, so the visible patch extends slightly past the raw anatomical footprint and its boundary lies inside triangles rather than along their edges.
2. For each vertex of the resulting patch geometry, compute an `aRegion` attribute in [0, 1]:
   - 1.0 if the vertex is fully interior (all incident triangles are in the original anatomical set).
   - 0.0 if the vertex only touches added border triangles.
   - Intermediate values are smoothed by averaging with neighbors (1–2 Laplacian passes over the patch adjacency graph) so the falloff follows a smooth contour rather than the triangle boundary.
3. Replace `MeshBasicMaterial` on `RegionMesh` with a small `ShaderMaterial` that:
   - Reads `aRegion` and computes `alpha = smoothstep(0.15, 0.55, aRegion) * uOpacity`.
   - Uses `uColor` for the fill.
   - `transparent: true`, `depthWrite: false`, `polygonOffset: true` (same as today) so it sits on the head without z-fighting.
   - `side: THREE.FrontSide` — back faces of the head no longer bleed through.
4. Raycasting (hover + click) stays on the same mesh, so hit area continues to match the visible fill. The extra border ring only widens the hit area by one triangle, which is imperceptible and keeps click/visual alignment.
5. Remove the current `regionEdges` / `boundaryEdges` machinery from the render path (it is already not rendered, but drop the unused computation to keep the file focused). Keep `HEAD_REGION_IDS` and all region IDs.

Result: each region reads as one continuous patch with a soft, smooth perimeter that follows the curved head surface. No triangular spikes, no exposed mesh edges, no permanent outline.

## 2. Refine visual states and background

- Background: set the `<Canvas>` `style={{ background: '#FFFFFF' }}` (and ensure the page container behind it is white). No scene fog, no gradient.
- Region colors — all 9 regions identical:
  - Default: `uOpacity = 0` (fully invisible).
  - Hover: `uColor = #DCE8FE`, `uOpacity = 1` (soft light-blue fill).
  - Selected: `uColor = #4F86F7`, `uOpacity = 1` (Vagalume blue, steady — remove the current pulsing animation so selected regions read as a solid state).
  - Selected + hover: selected color wins.
- The head silhouette fill and the `EdgesGeometry` contour lines currently drawn on top of the head are what create the "wireframe" look. Keep the silhouette fill (needed to occlude far-side region patches) but drop its visible tint to pure white with low opacity, and **remove the `<lineSegments>` contour overlay** so the head is a clean white form with no permanent wires. The 3D shape stays readable from lighting on the region patches during hover/selection; the head model itself is unchanged.

## 3. Files touched

- `src/components/Head3D.tsx` — only file changed:
  - `paintRegions`: emit patch geometry with a one-ring border and an `aRegion` vertex attribute.
  - New tiny `RegionMaterial` (ShaderMaterial) with `uColor`, `uOpacity`, smoothstep alpha on `aRegion`.
  - `RegionMesh`: swap material, drive `uColor`/`uOpacity` from `hovered` + `selected`, drop the `useFrame` pulse.
  - `HeadMesh`: remove the `EdgesGeometry` `<lineSegments>`; set silhouette material to white low-opacity; drop unused `regionEdges` / `boundaryEdges` code paths.
  - `Head3D`: white canvas background.

## 4. Out of scope (unchanged)

- Head GLB, its proportions, camera, `OrbitControls` settings.
- `paintRegions` anatomical thresholds (yCrownBot, yHairline, yBrow, xTempleIn, etc.).
- Region IDs and the selection/deselection logic in the parent component.
- Selected-regions panel and page layout.
