
## Goal

Replace the current stitched face+shell with a single, smooth, recognisable 3D head where all 9 headache regions are painted directly onto the anatomically-correct surface, with visible gaps between regions, no wireframe/facets, and Vagalume's existing selected-state colour. Add a one-time Woman/Man picker at the start of the experience.

Priority: one model working end-to-end (Woman first), then duplicate the setup for Man.

## 1. Replace the head geometry

Remove the current setup entirely:

- Delete the face OBJ + procedural cranium/ear/neck stitching in `src/components/Head3D.tsx`.
- Delete the outer ellipsoidal shell used today for Crown / Back of head.
- Delete `src/assets/head-face.obj.asset.json` (and remove the CDN asset via `lovable-assets delete`).

Bring in two complete CC0 head+neck GLB models (smooth, mid-poly, no hair cards, no separate accessories):

- `head-woman.glb`, `head-man.glb`, uploaded via `lovable-assets`, referenced through `.asset.json` pointers under `src/assets/`.
- Sources considered, in order: Poly Haven CC0 head scans → Sketchfab CC0 head busts → Khronos glTF sample "Head" assets. I verify the licence page on each candidate before uploading. If none of the candidates pass CC0 verification, I stop and ask you to either approve an alternative source or drop your own `.glb` files in.
- Normalise each model on load: centre at origin, scale to head height ≈ 1.6, orient +Y up / +Z forward, so region math is identical across both models.

Only one head mesh is rendered at a time — no floating shells, no halos, no extra geometry for any region.

## 2. Paint the 9 regions directly on the head surface

Regions are painted **per triangle** based on the triangle centroid in head-local coords, using anatomy landmarks derived from the actual mesh bounding box (not fixed numbers), so the same rules work for both Woman and Man:

- **crown** — top cap of the scalp: `y > yBrow + 0.75·(yTop−yBrow)`, `|z| < depth·0.35`.
- **back_head** — posterior skull: `z < zEarLine`, `y > yJaw`, excluding the crown cap and excluding anything below the skull/neck seam.
- **forehead** — front only, above brow to hairline: `z > 0`, `yBrow < y < yHairline`, `|x| < faceHalfWidth·0.55` (excludes nose bridge sides by also requiring outward-facing normal `n·+Z > 0.55`).
- **left_temple / right_temple** — lateral band between outer eye corner and ear, split by `sign(x)`: `yEyeLine < y < yBrow+ε`, `|x| > faceHalfWidth·0.55`, in front of the ear line.
- **left_jaw / right_jaw** — lower lateral face following the jawbone: below cheekbone line `y < yCheek`, above chin/neck seam, front-facing (`n·+Z > 0.2`), split by `sign(x)`. Explicitly excludes chin front-centre, lips, nose, ears.
- **left_neck / right_neck** — lateral neck below the jaw/skull seam, split by `sign(x)`; excludes throat centre-front and nape centre-back so left/right are cleanly separated.
- **Excluded from all regions** (visible surface, not selectable): eyes/eye sockets, nose, mouth/lips, chin front, ears, throat centreline, nape centreline. These vertices belong to the base mesh only.

Landmarks (`yBrow`, `yEyeLine`, `yCheek`, `yJaw`, `yHairline`, `zEarLine`, `faceHalfWidth`, `depth`) are computed once per model from the mesh's bounding box and a small tuning table per model (Woman/Man) so the same 9 rules land on the right anatomy on each head. Tuning lives in `src/lib/headLandmarks.ts` as a plain data table — no per-vertex hand-painting.

### Gaps between regions

After bucketing, drop any triangle whose 3 vertices don't all agree on the same region (i.e. triangles that straddle a boundary). That leaves a naturally curved, subtle gap between neighbouring regions, following the surface — no straight seams, no separate gap geometry.

Gap width is controlled by a single "shrink" pass: for each region submesh, discard triangles whose distance (in head-local space) to the nearest other region's triangles is under a small threshold. One knob, tuned once, applied to both models.

## 3. Rendering & visual style

One head mesh, three layers, all on the same geometry:

1. **Soft sculpt pass** — the whole head with a very light, matte `meshStandardMaterial` (or `meshBasicMaterial` + one soft directional + one ambient light) in the existing `--surface` / `--head-line` token range. Gives volume and orientation without looking medical. `flatShading: false`, `smoothShading` on merged normals, roughness ≈ 1.
2. **Region overlays** — the 9 painted submeshes rendered slightly along vertex normals via `polygonOffset`, invisible when idle, subtle hover tint, and on selection filled with `--head-selected` plus an additive `--head-selected-glow` for the soft luminous feel. Same colour tokens as the 2D map — no new colours, no generic blue.
3. **Delicate interface lines** — thin, low-opacity lines ONLY along the boundaries of the 9 selectable regions (built from the gap edges, not `EdgesGeometry` of the whole mesh). This is the "10% delicate lines" layer.

Explicitly removed:
- `EdgesGeometry` of the full head → no polygon edges, no triangulation, no wireframe across face.
- Any latitude/longitude rings.
- Any sharp low-poly look — we rely on the smooth GLB + smoothed normals.

Lighting: one soft ambient (`intensity ~0.9`) + one very soft directional key from front-top; no rim light unless the silhouette reads flat, in which case a barely-visible rim in `--head-line` at low intensity.

## 4. Woman / Man picker (one-time)

Not a persistent toggle. On first mount of the map:

- Show a small centred overlay: "Which model would you like to use?" with two buttons: **Woman** and **Man**.
- Store the choice in a component-level state + `sessionStorage` under `vagalume.headModel` so a reload within the session doesn't re-ask.
- After choice, render only the selected model. No toggle UI visible afterwards.
- A tiny "Change model" text link stays available in the sidebar footer for the experiment (so we can compare both during the spike), but it is not a primary control.

For this spike I ship the Woman model complete and correct first (geometry + all 9 regions + gaps + selected state). The Man model is added once the Woman model is validated, reusing the exact same painter and landmarks table — only the GLB and the landmark tuning row change.

## 5. Interaction (unchanged contract)

- `HEAD_REGION_IDS`, `HeadRegionId`, `HEAD_REGION_LABELS` stay identical. Sidebar in `src/routes/index.tsx` is unchanged.
- `OrbitControls`: drag to rotate, polar clamps loosened so crown and back-of-head are reachable. No zoom, no pan.
- Click on a region submesh → toggle. Click on unassigned skin (nose, ears, eyes, throat centre) → no-op. Sidebar buttons mirror selection.

## 6. Files

- **New**: `src/assets/head-woman.glb.asset.json`, `src/assets/head-man.glb.asset.json` (uploaded via `lovable-assets`).
- **New**: `src/lib/headLandmarks.ts` — per-model landmark tuning table (Woman first, Man stubbed until step 4b).
- **New**: `src/lib/paintHeadRegions.ts` — pure painter: `(geometry, landmarks) → { regionGeometries, boundaryLineGeometry, baseGeometry }`, including gap shrink. Memoised on geometry uuid.
- **New**: `src/components/HeadModelPicker.tsx` — first-run Woman/Man overlay.
- **Rewritten**: `src/components/Head3D.tsx` — GLB load via `useGLTF`, run painter, render soft base + boundary lines + region overlays, wire clicks. No shell, no `EdgesGeometry` of the full head, no procedural stitching.
- **Deleted**: `src/assets/head-face.obj.asset.json` (+ CDN asset).
- **Trimmed**: `src/lib/headRegions.ts` — unchanged export shape; verify no leftover constants.
- **Edited**: `src/routes/index.tsx` — mount `HeadModelPicker`, pass chosen model to `Head3D`.
- **Unchanged**: `src/styles.css` colour tokens, sidebar layout, route metadata.

## 7. Verification before hand-off

- Playwright screenshots at 1280×1800 from front, 3/4, side, back for the Woman model. Each of the 9 regions is clicked and I confirm:
  - Selection lights only the intended anatomy (e.g. Forehead does NOT include nose, cheeks or eye area).
  - Visible curved gaps exist between neighbouring regions.
  - No wireframe / triangulation on face, no polygon facets in silhouette.
- Model picker appears on first load, disappears after choice, does not reappear on selection changes.
- Build passes (`bun run build`), no TS errors, no console errors.

## Open items I decide as I go (not blocking)

- Exact CC0 GLBs. I verify licence pages before upload; if I can't confirm CC0 for both, I stop and ask you to approve alternates or supply files.
- Whether Man model ships in this same pass or a follow-up — depends on how long anatomy tuning takes on Woman first.
