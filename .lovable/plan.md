## Goal

Restore the previous line-based visual style of the 3D head, applied to the current procedural head geometry. Region painting, anatomical mapping, picker, selection logic, and sidebar stay exactly as they are now.

## What "previous visual style" means here

The version before the latest changes rendered the head as:

- A highly transparent base mesh (`meshBasicMaterial`, opacity ≈ 0.12) in the `--surface` tone, so the silhouette barely shows as a soft wash.
- A `THREE.EdgesGeometry` pass over the full head geometry with an ~18° angle threshold, drawn as thin `lineSegments` in `--head-line` — this is what made it read as a delicate line drawing rather than a sculpted solid.
- No `meshStandardMaterial`, no hemisphere/directional lighting rig, no soft matte "sculpt" pass.
- Selected regions still used `--head-selected` / `--head-selected-glow` (unchanged).

## Changes (visual only)

Edit **only** `src/components/Head3D.tsx`:

1. Replace the soft sculpt pass:
   - Swap `meshStandardMaterial` on `built.combined` for `meshBasicMaterial` with `color: PALETTE.base`, `transparent: true`, `opacity: 0.12`, `depthWrite: false`, `side: DoubleSide`. Keep `raycast={() => null}`.
2. Add the line-drawing pass on top of the base mesh:
   - Build `new THREE.EdgesGeometry(built.combined, 18)` inside the same `useMemo` that owns `built` (so it's disposed with the rest).
   - Render as `<lineSegments>` with `lineBasicMaterial`, `color: PALETTE.line`, `transparent: true`, `opacity` ≈ `0.55`, `depthWrite: false`, `raycast={() => null}`.
3. Remove the lighting rig from `<Canvas>`: delete `hemisphereLight` and the three `directionalLight`s. `meshBasicMaterial` needs no lights, matching the previous look.
4. Keep the existing region-boundary `lineSegments` (`painted.boundaryLines`) — it already renders the delicate interface lines between regions and belongs with the line aesthetic.
5. Keep everything else in `Head3D.tsx` untouched: `RegionMesh`, `PALETTE`, `useTokens`, `HeadMesh` region loop, `OrbitControls`, camera, and the `model` prop wiring.

## Explicitly NOT changed

- `src/lib/proceduralHead.ts`, `src/lib/paintHeadRegions.ts`, `src/lib/headRegions.ts` — geometry, landmarks, region assignment, gap logic all stay.
- `src/components/HeadModelPicker.tsx` and the Woman/Man flow in `src/routes/index.tsx`.
- `src/styles.css` colour tokens.
- Selection behaviour, hover, pulse animation, sidebar, clear/change-model buttons.

## Verification

- `bun run build` clean, no TS errors.
- Playwright at 1280×1800: head reads as a delicate line drawing (edges visible, base barely tinted, no matte sculpt shading). Click one region per side and confirm selection still lights the correct anatomy with the pulsing `--head-selected` glow. Confirm the Woman/Man picker still appears on first load only.
