
## Goal

Replace the current segmented ellipsoid with a **recognisable 3D human head** (skull, forehead, temples, face, jaw, ears, back of head, neck), then paint the existing 9 headache regions onto the real surface of that mesh and re-apply the Vagalume line-drawn look.

Priority order (from the brief): anatomy first, correct region mapping second, 3D interactivity third, line style last.

## 1. Bring in a real head mesh

- Source a permissively-licensed (CC0) anatomical human head GLB — a low/mid-poly stylised bust with head + neck, no hair cards. Candidates: Poly Haven / Sketchfab CC0 head scans, or the Khronos sample "MaleHead"-style asset. I'll pick one, verify the license page says CC0/public domain, and download it in-sandbox.
- Upload the `.glb` via `lovable-assets` so it lives on the CDN, not in the repo. Reference it through a generated `.asset.json` pointer.
- Load it with `useGLTF` from `@react-three/drei` (already installed). Normalise: center on origin, scale so head height ≈ 2 units, orient +Z forward / +Y up so region math is stable regardless of source model.

If the chosen model can't be verified CC0, I stop and ask you to either approve a different source or drop your own `.glb` into the project — I won't ship a model whose license I can't confirm.

## 2. Paint the 9 regions onto the actual mesh (once, at build/load time)

"Painted vertex groups" on a mesh we don't own means: for each vertex of the loaded head, decide which region (or none) it belongs to, based on its position in head-local space. This is done **once** after load, then cached.

Region assignment rules (head-local coords, +Y up, +Z forward):

- **crown** — top of skull, `y > 0.55·H`, behind the brow ridge
- **forehead** — front upper face band above the brow, `z > 0`, `0.15·H < y < 0.55·H`, `|x| < 0.6·W`
- **left_temple / right_temple** — side of skull between eye line and top of ear, split by `sign(x)`
- **left_jaw / right_jaw** — lower face below the cheekbone line, front-facing, split by `sign(x)`. Explicitly excludes ears.
- **back_head** — occiput, `z < 0`, above the neck line
- **left_neck / right_neck** — vertices below the jawline / head–neck seam, split by `sign(x)`
- **ears** — excluded from all regions (unselectable, but visible) so they don't get swallowed by temple/jaw
- vertices that don't match any rule are unassigned (visible head surface, not selectable)

The thresholds are tuned against the actual mesh's bounding box after normalisation, so they follow the anatomy rather than a sphere. Rules follow the **curvature and anatomy**, not horizontal/vertical bands — temples wrap the side, jaw hugs the lower face, back-of-head is a true occipital cap.

For each region I then build a dedicated `BufferGeometry` containing only the triangles whose 3 vertices all belong to that region. That gives me 9 real submeshes glued to the head surface — clickable via raycast, highlightable independently, following the contours exactly.

## 3. Rendering & style

Layered look, all sharing the same head geometry:

1. **Base skin pass** — the head mesh with a very soft, near-background `meshBasicMaterial` (matte, no shading noise), so the silhouette reads as a head, not a shaded medical bust.
2. **Contour lines** — Three.js `EdgesGeometry` on the head mesh with a low angle threshold (~18°), rendered as thin lines in `--head-line`. This traces the actual facial and skull contours (brow, nose bridge, jawline, ear rim, occiput) instead of latitude/longitude rings.
3. **Region overlays** — the 9 painted submeshes rendered slightly offset along vertex normals (polygonOffset) with `--head-selected` fill + a subtle bloom-like additive glow when selected; invisible-but-hit-testable when unselected; faint tint on hover.
4. **Neck** — same treatment; its geometry is already part of the GLB.

Palette and selected-state colours stay on the existing tokens (`--head-line`, `--head-line-strong`, `--head-selected`, `--head-selected-glow`) — no new colors introduced.

Removed from the current implementation:
- `HeadWire` / `NeckWire` latitude+longitude ring generators
- `SphereGeometry` / `CylinderGeometry` region patches
- `REGION_PATCHES` spherical-coord table in `src/lib/headRegions.ts`

## 4. Interaction (kept identical to today)

- Same `HEAD_REGION_IDS`, same `HEAD_REGION_LABELS`, same toggle contract to `src/routes/index.tsx` — the sidebar and selection state don't change.
- `OrbitControls` drag-to-rotate stays; polar clamps loosened slightly so back-of-head is reachable.
- Click on a region submesh → toggle that region. Click on skin outside any region → no-op. Sidebar buttons still mirror the selection.

## 5. Files touched

- **New**: `src/assets/head.glb.asset.json` (CDN pointer from `lovable-assets create`)
- **New**: `src/lib/paintHeadRegions.ts` — takes a loaded head mesh, returns `{ regionGeometries: Record<HeadRegionId, BufferGeometry>, contourGeometry }`. Pure function, memoised on the source geometry's uuid.
- **Rewritten**: `src/components/Head3D.tsx` — loads the GLB via `useGLTF`, runs the painter, renders base + contour + region layers, wires clicks.
- **Trimmed**: `src/lib/headRegions.ts` — keep `HEAD_REGION_IDS`, `HeadRegionId`, `HEAD_REGION_LABELS`; delete the sphere/cylinder patch table and scale/radius constants (no longer meaningful).
- **Unchanged**: `src/routes/index.tsx`, `src/styles.css` tokens, sidebar, route metadata.

## 6. Verification before I hand it back

- Screenshot the head via Playwright from front, 3/4, side and back at 1280×1800 and confirm it reads as a human head at each angle.
- Click each of the 9 regions in the 3D view and confirm the correct sidebar entry lights up, and vice versa.
- Confirm ears are visible but not accidentally selectable.
- Build passes (`bun run build`).

## Open items I'll decide as I go (not blocking)

- Exact CC0 model — I'll pick the cleanest low-poly bust I can license-verify; if none pass, I'll stop and ask.
- Whether to add a very faint rim light for silhouette readability — only if the flat pass looks muddy.
