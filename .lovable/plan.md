# Fix: remove the broken face-OBJ dependency

## Why it's failing

`src/components/Head3D.tsx` loads `head-face.obj` via
`useLoader(OBJLoader, headFaceAsset.url)`. That asset URL now returns 404, so the loader throws, the Canvas crashes, and the route's error boundary renders "This page didn't load".

## Fix (scope-limited)

Drop the external OBJ entirely and build the head from the pieces we already assemble procedurally (cranium ellipsoid + ears + neck), extended with a simple procedural face front so the silhouette still reads as a head. No new assets, no network fetch, so nothing to 404.

Changes, all inside `src/components/Head3D.tsx`:

1. Remove `import headFaceAsset` and the `OBJLoader` import.
2. Delete `useHeadGeometry()` (the loader hook).
3. Replace `buildHead(faceRaw)` with `buildHead()` that:
   - Starts from an ellipsoid skull sized to the current `H`/`W` bounds we already use.
   - Flattens the front (`z > 0`) slightly and adds a small nose bump + brow ridge by displacing vertices along `+Z` inside a central mask — enough to keep the anatomical thresholds (brow, eye line, mouth, chin) meaningful for region painting.
   - Reuses the existing ear ellipsoids and neck cylinder.
   - Runs the same `paintRegions` we just fixed, unchanged.
4. Delete the file `src/assets/head-face.obj.asset.json` (dead reference).

Rendering, `RegionMesh`, `Head3D`, `OrbitControls`, colours, layout, region IDs, and the anatomical mapping rules all stay exactly as they are.

## Verification

- Reload preview at `/`, confirm no runtime error and the head renders.
- Playwright at 1280×1800: front, 3/4, side, back; click each of the 9 sidebar regions and confirm the highlight lands on the correct anatomical area.
- `bun run build` passes.

## Note

This is the smallest fix that unblocks the page. It slightly reduces facial detail (no scanned face mesh), but the previous OBJ-based version is currently unreachable anyway. If you'd rather I re-upload a fresh CC0 face OBJ and keep the scanned-face look, say so and I'll do that instead.
