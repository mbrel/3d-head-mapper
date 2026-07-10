# Fix: precise anatomical region mapping

Only `paintRegions` in `src/components/Head3D.tsx` changes. Model, style, interaction, colours, layout untouched.

## What's wrong today

`paintRegions` classifies triangles by centroid position against a few Y/Z bands. That is why:

- **Forehead** grabs the nose and upper cheeks (any front-facing triangle above the brow line, regardless of how far forward it sits).
- **Jaw** grabs the chin, lips and lower nose (everything front-facing below the brow that isn't temple).
- **Temples** creep onto the cheekbone and the ear.
- **Crown / Back of head** appear as an outer "halo" because they live on the procedurally added cranium hemisphere and are the only regions painted there — so the cranium reads as a separate shell wrapping the face.

## New mapping rules

Switch from position-only bands to **position + surface normal + face-plane distance**, all computed per triangle in head-local space. This lets us exclude protruding features (nose, lips, chin tip, ear) from flat regions like forehead and jaw.

Bounds recomputed from the merged mesh: `H = yTop − yBot`, `W = xMax`, face plane at `z = 0`.

Anatomical thresholds (tuned to the actual composite mesh):

- `yHairline  = yTop − 0.18·H`   → above this on the front = scalp, not forehead
- `yBrow      = yTop − 0.40·H`   → forehead lower bound
- `yEyeLine   = yTop − 0.46·H`
- `yMouth     = yTop − 0.68·H`
- `yJawTop    = yTop − 0.78·H`
- `yChin      = yTop − 0.90·H`   → below this = neck
- `xTempleIn  = 0.45·W`          → inside this on X = central face, not temple
- `xEarBand   = [0.78·W, 0.98·W]` at ear height = ear (excluded)
- Normal helpers: `nFront = n·(+Z)`, `nSide = |n·(±X)|`, `nUp = n·(+Y)`

Classification order (first match wins):

1. **Neck (left/right)** — `cy < yChin` AND `nUp < 0.2` (excludes underside of jaw). Split by `sign(cx)`.
2. **Crown** — `cy ≥ yHairline` AND `nUp > 0.35`. Top cap of the actual skull surface, not a floating dome.
3. **Back of head** — `cz < −0.10·W` AND `cy ≥ yChin` AND not already crown. Occiput only; excludes neck.
4. **Ears (excluded, unselectable)** — `|cx| ∈ xEarBand` AND `cy ∈ [yMouth, yEyeLine]` AND `nSide > 0.6`.
5. **Temple (left/right)** — `cy ∈ [yEyeLine, yHairline]` AND `|cx| ≥ xTempleIn` AND `nSide > 0.45` AND not ear. Split by `sign(cx)`.
6. **Forehead** — `cy ∈ [yBrow, yHairline]` AND `cz > 0` AND `nFront > 0.55` AND `|cx| < xTempleIn` AND triangle centroid within `0.35·W` of the face plane along the local surface (rejects nose bridge / brow ridge protrusion).
7. **Jaw (left/right)** — `cy ∈ [yChin, yJawTop]` AND `cz > −0.05·W` AND `nFront > 0.35` AND `|cx| ≥ 0.15·W` (excludes chin centre, lips, mouth). Split by `sign(cx)`.
8. Anything else (nose, lips, chin front, cheeks between mouth and eye, ear interior) → **unassigned**: visible surface, not selectable. This is the key change — we stop force-assigning every triangle.

## "Halo / outer shell" note

There is no separate halo mesh in the code — the cranium hemisphere is merged into the single head geometry (`full`) and edges/base are drawn from that one mesh. What reads as a halo is that **only crown and back_head are currently painted onto the cranium half of the merged mesh**, so it visually detaches from the face when highlighted or hovered.

The new rules fix this two ways:
- Crown is constrained to `nUp > 0.35` so it sits as a scalp cap on the actual top surface, not the full rear dome.
- Back-of-head is constrained by `cz < −0.10·W` and `cy ≥ yChin` so it hugs the occipital surface.
- Nothing else about the geometry construction changes.

If after implementation the cranium hemisphere itself still visually reads as a floating shell (independent of region selection), I'll flag it and ask before touching geometry — the brief says don't change the model.

## Files touched

- `src/components/Head3D.tsx` — rewrite `paintRegions` only. Signature, callers, rendering, edges, base mesh, `RegionMesh`, `Head3D` component all unchanged.

Nothing else changes.

## Verification

Playwright at 1280×1800: front, 3/4, side, back, top. For each of the 9 regions, click in the sidebar and screenshot; confirm highlight stays inside the anatomical area described above and nose/lips/cheeks/ears never light up.
