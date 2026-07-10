# Fix 3D region mapping — use the 2D headache SVG as source of truth

Do not touch the 3D head model, camera, layout, IDs, or selection logic. Only rework how `paintRegions` classifies triangles in `src/components/Head3D.tsx` and how region boundaries are drawn.

## 1. Source of truth (from Headache Tracker project)

Reading `src/assets/logHeadSvg.svg` and `BackHeadSvg.svg` in the referenced project confirms the actual anatomy of each region (they are NOT what the current 3D thresholds assume):

- **crown** — narrow horizontal cap sitting on the very top of the skull (a thin band, not a large dome).
- **forehead** — front-face band between the two temples, above the brow, below the crown/hairline. Central, not wrapping to the sides.
- **left/right temple** — tall lateral strips on the sides of the head, running from just under the crown down to jaw level, sitting in front of the ear and behind the outer brow. They are large regions covering the whole side of the cranium above the jaw.
- **left/right jaw** — lower-lateral face covering cheek + jawbone, from just under the temple down to the chin line. On the FACE, not the neck.
- **left/right neck** — lateral surfaces of the neck, below the jaw and skull, above the shoulders. Front + side of the neck, not the back.
- **back_head** — the entire rear cranium (whole occipital dome from crown line down to the base of the skull). It is the only rear region.

The 2D SVG also excludes eyes, nose, mouth, chin front, and shoulders — those stay non-selectable in 3D too.

## 2. Rebuild `paintRegions` thresholds

Replace the anatomical thresholds in `paintRegions` in `src/components/Head3D.tsx` (only that function + its helpers). New rules per triangle centroid `(cx,cy,cz)` and averaged normal `(nFront,nUp,nSide)` in the existing normalized head-local space, with `H` = total height, `W` = `xMax`, `gap = H*0.012`:

```text
Verticals (top → bottom):
  yTop
  yCrownBot   = yTop - H*0.10       // crown = top 10% cap
  yHairline   = yTop - H*0.20
  yBrow       = yTop - H*0.42
  yOuterEye   = yTop - H*0.48
  yJawTop     = yTop - H*0.72       // top of jaw / bottom of temples
  yChin       = yTop - H*0.88
  yNeckBot    = yTop - H*1.12 (clamped ≥ yBot + H*0.02)

Laterals:
  xForeheadMax = W*0.42
  xTempleIn    = W*0.42
  xTempleOut   = W*0.95
  xEarMin/Max  = keep current ear exclusion
```

Classification order (first match wins, ears skipped first):

1. **crown**: `cy > yCrownBot + gap` AND `nUp > 0.55`. No lateral limit — full top cap.
2. **back_head**: `cz < -W*0.05` AND `nFront < -0.15` AND `cy > yJawTop + gap` AND `cy < yTop - H*0.02`. Covers the whole rear cranium from crown line down to skull base. Excludes crown (rule 1) and neck (below `yJawTop`).
3. **forehead**: `nFront > 0.55` AND `cy ∈ [yBrow + gap, yHairline - gap]` AND `|cx| < xForeheadMax - gap`. Front-centre only.
4. **left/right temple**: `nSide > 0.45` AND `cy ∈ [yJawTop + gap, yHairline - gap]` AND `|cx| ≥ xTempleIn` AND excludes ear band. Split by `sign(cx)`. Large lateral strip.
5. **left/right jaw**: `nFront > 0.3` AND `cy ∈ [yChin + gap, yJawTop - gap]` AND `|cx| ≥ W*0.15` (skip mouth/chin centre) AND `cz > -W*0.05` (face side only). Split by `sign(cx)`.
6. **left/right neck**: `cy ∈ [yNeckBot, yChin - gap]` AND `nUp > -0.3` AND `|cx| > W*0.05` AND `cz > -W*0.20` (skip nape/back). Split by `sign(cx)`.

Every remaining triangle (nose, lips, chin front, eyes, cheeks centre, ears, nape overlap, under-jaw, shoulders) stays unselectable. Left/right rules are strict mirrors around `x=0`, so symmetry is automatic.

## 3. Smooth wire boundaries (replace jagged edge loops)

The current `boundaryEdges()` returns raw mesh edges → jagged/sawtooth. Replace it with a smoothed outline generator:

- Compute the boundary edges as today (edges appearing in exactly one triangle of the patch).
- Chain edges into ordered loops via a shared-vertex adjacency map (quantized keys).
- For each loop, run a **Chaikin corner-cutting smoothing pass, 2 iterations**, producing a soft polyline. Loops are closed.
- Project each smoothed vertex back onto the head surface: raycast from the point along its averaged patch normal toward the head centroid, snap to the nearest `built.full` triangle hit (using a `THREE.Raycaster` against a temporary `Mesh(built.full)`). This guarantees the wire lies on the model surface even after smoothing.
- Emit a `THREE.BufferGeometry` of consecutive segment pairs for `THREE.LineSegments`.

Small anatomical gaps (`gap = H*0.012`) are already applied at the classification step, so neighbouring loops visibly separate on the surface.

## 4. Rendering (unchanged behaviour, tuned material)

Keep the existing wire pass:

```tsx
<lineSegments geometry={eg} renderOrder={3} raycast={() => null}>
  <lineBasicMaterial color={tokens.lineStrong} transparent opacity={0.95}
    depthTest polygonOffset polygonOffsetFactor={-4} />
</lineSegments>
```

Selection fill (`RegionMesh`) already lives on the same patch geometry — no change needed; the pulsing fill will now stay inside the smoothed anatomical patch, and it already uses `--head-selected` (Vagalume selected colour).

## 5. Files touched

- `src/components/Head3D.tsx` — rewrite `paintRegions` thresholds; replace `boundaryEdges()` with the chain+Chaikin+snap version; no other changes.

Nothing else in the project changes: model, camera, orbit controls, page layout, region IDs, selection state, sidebar panel all stay identical.

## 6. Verification

Playwright at 1280×1800 against `http://localhost:8080`:

1. Screenshot front, left profile, right profile, top, back of the head with no selection — confirm 9 smooth wire loops on the correct anatomical areas, no jagged edges, no wires on nose/eyes/lips/chin front/shoulders, clear gaps between neighbours, left/right visually symmetric.
2. Click each of the 9 sidebar entries in turn — confirm the pulsing fill lies exactly inside its wire loop, on the correct anatomy (e.g. Left jaw fills the left cheek/jawbone, NOT the neck; Crown fills only the top cap; Back of head fills the whole rear skull).
3. Rotate — wires stay glued to the surface at every angle.
