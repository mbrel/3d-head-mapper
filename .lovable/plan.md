## Scope

Only `buildRegionPatches` and `quadToSurfacePatch` in `src/components/Head3D.tsx`. No other file, no other behaviour changes.

## 1. Fix Right neck

Symptom: right_neck has a portion escaping the neck surface — either a floating slab where rays miss the mesh, or the outer edge wrapping onto the wrong side. Root cause: the quad lives on the front plane at `z = zFrontPlane` with `xOuter = ±0.32*W`, and its projection normal is `(side*0.25, 0, 1)`. Samples near the outer/back corner miss the neck mesh entirely; the fallback keeps them at the raw planar position, producing a floating strip out in space. Left neck happens to hit because of an incidental mesh coverage difference, but the same fragility exists.

Fix — two small, targeted changes:

- **Tighten the right_neck quad footprint** so every sample lands on the neck surface:
  - `xInner = side * W * 0.06`, `xOuter = side * W * 0.22` (was 0.05 / 0.32).
  - Keep `yNeckTop` / `yNeckBot`, same z-plane. Apply the same tighter footprint to left_neck for symmetry (it stays visually identical because it was already fitting; only the outer band that would have floated is trimmed).
- **Drop planar fallback in `quadToSurfacePatch`**: when a ray misses the surface, mark the grid vertex as null and skip any triangle that references a null vertex when emitting positions. This guarantees no region can ever extend into empty 3D space, on any region, not just right_neck. This is a safety net; the tightened footprint is the real fix.
- **Cast rays from both sides** for side-facing regions: use `Raycaster` from `planar + normal*3` AND from `planar - normal*3` (pick the closer hit whose face normal faces the ray origin). This prevents a ray from tunneling through the near side of the neck and hitting the far side, which is what makes a patch appear on the opposite side of the model.

Anatomical position, footprint feel, region ID, hit/selection logic all preserved.

## 2. Slightly round region corners

Add a corner-rounding step to `quadToSurfacePatch` that operates in the quad's 2D (u, v) parameter space BEFORE projecting to the surface. This keeps every region in its exact plane, size, and orientation — only the four sharp 90°/angled corners get a small bevel.

Implementation:

- Introduce a corner radius `r = 0.12` (in uv units, so ~12% of the shorter side). Consistent across all regions.
- For each grid sample `(u, v)` in `[0,1]²`, compute a "corner mask": distance from the nearest corner in uv space. If the sample falls inside the corner's square of side `r` AND outside the quarter-circle of radius `r` centred at the inset corner point `(r, r)` (mirrored per corner), mark it as null (same skip path as the miss case above).
- Result: the quad's four right-angle corners are replaced by a quarter-circle bevel of radius `r`. Straight edges between corners are untouched. Region remains polygonal in character (four straight edges + four small rounded corners), never organic.
- Apply to every region uniformly. Regions whose quads are already visually diagonal (jaw, temple) get the same small bevel at their four parameter-space corners, which reads as a subtle softening without changing footprint.

Because the mask runs in uv space before the surface projection, footprint, position, and anatomical alignment are byte-identical apart from the four small corner cutouts.

## Verification

- Rotate the head 360°: right_neck stays flush to the right lateral neck, no floating strip, no wrap to the opposite side; every other region unchanged in position/size.
- All region corners show a small consistent bevel; edges between corners remain straight.
- No changes to colours, hover, selected pulse, camera, IDs, hit logic, or any file other than `src/components/Head3D.tsx`.
