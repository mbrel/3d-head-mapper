# Restore the original head appearance

## What went wrong

To unblock the 404 on `head-face.obj`, I swapped the whole head for a plain procedural ellipsoid + nose/brow bumps. That works but visibly changes the look — the scanned-face silhouette, edge lines and proportions you had before are gone.

## Fix

Bring back the previous head visuals, but source the mesh from an asset that is actually bundled by Vite (so it can't 404), and keep the region-mapping fix from the last iteration.

Changes, all inside `src/components/Head3D.tsx` (+ one new asset):

1. Add a real CC0 head mesh to the repo as `src/assets/head.glb` (binary glTF, ~200–400 KB, CC0 from Poly Haven / Sketchfab CC0). Import it with `?url` so Vite fingerprints and serves it:
   ```ts
   import headUrl from "@/assets/head.glb?url";
   ```
   This replaces the broken `head-face.obj.asset.json` indirection that caused the 404.
2. Load it with `GLTFLoader` inside a `useLoader` hook wrapped in `<Suspense>` (same shape as before). Extract the first `Mesh`, bake its world transform, and normalize it to the same head-local bounds we use for region math (centre at origin, height ≈ 1.6, +Z forward).
3. Rebuild `buildHead(faceGeom)`:
   - Use the loaded face mesh as the visible head surface (restores the original look: real facial geometry, cheekbones, nose, lips, ears if present).
   - If the GLB has no ears / no neck, keep the small ear ellipsoids and tapered neck cylinder from the current code as add-ons so the silhouette still reads correctly.
   - Recompute the merged geometry + `EdgesGeometry` from this, so the contour lines match the real mesh again (that's what gave it the "line-drawn head" style).
4. Keep `paintRegions` exactly as it is now — the anatomical thresholds (hairline, brow, eye line, mouth, jaw, chin, temple, ear band) already work against normalized head bounds, so they apply cleanly to the real mesh.
5. Delete the procedural ellipsoid/nose-bump/brow-ridge/chin-taper block introduced in the last fix.
6. Error-handling: `<Suspense>` fallback = `null` (as today) and an error boundary around the Canvas so a future asset problem shows a small inline message instead of the whole-page "This page didn't load" screen.

Nothing else changes: `RegionMesh`, `Head3D`, `OrbitControls`, colours, layout, 9 region IDs, selection colours, rotation behaviour, interaction — all untouched.

## Verification

- Reload `/`: head renders with the original scanned-face look, no 404 in Network tab.
- Playwright at 1280×1800, screenshots at front / 3-4 / side / back; click each of the 9 sidebar regions and confirm the highlight lands on the correct anatomy.
- `bun run build` passes and the GLB is emitted as a hashed asset under `/assets/`.

## One thing I need from you

I don't have a specific CC0 head GLB picked yet. Two options:

- **A. You upload one** (drag a `.glb` into chat). Best if you have a specific look in mind — I'll wire it up as-is.
- **B. I pick a neutral CC0 head** from Poly Haven / Sketchfab CC0 and bundle it. Faster, but the exact face won't match whatever the previous OBJ was.

Tell me A or B (and attach the file if A) and I'll implement.
