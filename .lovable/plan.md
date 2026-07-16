Four scoped fixes, all in `src/components/Head3D.tsx` and `src/styles.css`. No architectural changes — the DecalGeometry projection layer stays.

## 1. Close every region outline

Root cause: the contour drawn onto the decal texture is closed, but `DecalGeometry` clips wherever the projector box extends past the mesh surface. Regions read as "open" (forehead top, jaw top, neck top, back-head sides) because parts of the contour fall outside the head silhouette or past a sharp edge (chin, hairline, shoulder), so the stroke has nothing to render on.

Two changes per affected region:

- **Grow projector depth so no contour edge falls off the surface.** Depth (`size.z`) becomes the largest of the three axes for every region, always ≥ the head width `W`. Front-projected regions (forehead, eyes) get `size.z = W * 1.2`; back-projected (back_head_upper/lower) `W * 1.4`; side-projected (temples, jaw, neck, cervical) `W * 1.8` so the box reaches through the head to the mid-plane. This alone closes forehead, back_head, temples.
- **Shrink the contour envelope inside the box.** Currently contours use `~0.85` half-extent inside `[-1,1]`, right at the box edge. Move to `~0.72` so the drawn shape sits comfortably inside the projector footprint and never runs up against the clipping frustum, then compensate with slightly larger box `size.x`/`size.y` to end at the same visible size. Applied to all 14 regions.

After these two, run a visual verification pass (front + both sides + back screenshots) and, for any region still visibly open at a specific seam, nudge that single region's anchor inward (away from the offending silhouette edge) — no shape changes, just anchor.

## 2. Reposition eyes and re-align a few regions

- **Eyes**: shift outward from `x = ±0.22 W` to `x = ±0.30 W` and slightly up (`Y(0.295) → Y(0.28)`). This moves the shape off the drawn eyeball onto the orbital/socket rim + brow area, matching what "eye / orbital" clinically means and what the label suggests.
- **Temples**: pull top edge down slightly so they no longer clip into the eye region's new position, and center on `Y(0.20)` instead of `Y(0.18)`.
- **Jaw**: shift anchor up a touch (`Y(0.53) → Y(0.50)`) so the top of the jaw shape doesn't collide with the temple's new bottom.
- No changes to crown, back_head, neck, cervical positions — only their contours (see §3) and depths (§1).

## 3. Make shapes feel organic, not geometric

Replace `roundedRect` / `trapezoid` / `ellipse` calls with a single new helper `organicBlob(halfW, halfH, opts)` that returns a closed contour built from a Catmull-Rom-smoothed loop of ~6–8 anchor points with deterministic low-frequency wobble on each anchor (seeded per-region so left/right mirror each other). Output: a closed polygon of ~64 points that:

- Reads as a soft freehand outline (no straight edges, no uniform corners).
- Has intentionally uneven curvature — some sides tighter, some looser — mirroring how the illustrator would draw regions.
- Keeps left/right symmetry by mirroring the seed's x-anchor positions.

Region-by-region use:
- forehead, back_head_upper, back_head_lower, crown → `organicBlob` (replaces roundedRect / organicOval)
- temples, eyes → `organicBlob` with a wider aspect ratio (replaces ellipse)
- jaw → `organicBlob` with an asymmetric top-narrow / bottom-wide seed to preserve the mandible feel (replaces roundedRect that stood in for trapezoid)
- neck, cervical → `organicBlob` slightly taller than wide

`trapezoid`, `roundedRect`, `ellipse`, `organicOval` helpers are removed since nothing else uses them.

## 4. Ivory vs. canvas contrast

Currently `--surface: rgb(247, 243, 233)` (ivory) sits on `--canvas-surface: #F8FAFD` (near-white blue). Delta lightness ≈ 2% — barely visible, which is the "washed out" feeling.

Vagalume's palette (per `martinaperez.com/vagalume`) pairs a warm cream against a warmer/darker taupe-tinged neutral. Update tokens in `src/styles.css`:

- `--canvas-surface`: `#F8FAFD` → `#EDE6D8` (warm taupe, ~10% darker than ivory, same warm family — the ivory now sits on a background that shares its warmth, so it looks intentional instead of accidentally near-white).
- `--surface` (the head ivory): `rgb(247, 243, 233)` → `rgb(252, 247, 236)` (slightly lighter/brighter cream) — pushes ivory–canvas lightness delta from ~2% to ~8%, enough to read as clear figure-on-ground without going toward the previous blue.
- `--page-gradient`: swap the cool `#F5F8FF` stop for `#F5EFE1` so the surrounding page also lives in the warm family and the canvas card no longer looks like a foreign cool patch. Top stop stays white for a soft top-down fade.
- `--head-line-strong`: nudge from `oklch(0.50 0.01 255)` → `oklch(0.38 0.02 60)` (warm dark taupe, not blue-gray) so the contour lines sit in the same warm family as the fill and the selected blue keeps being the only cool color = the only "interactive" color.

No component-level color changes; the 3D renderer picks the new tokens up through `useTokens()` on the next mount.

## Verification

After editing, capture front / left / right / back screenshots via Playwright and confirm: (a) every region outline is a single closed loop with no gap, (b) eye shapes sit on the orbital rim not the eyeball, (c) no adjacent regions overlap or leave a visible gap, (d) ivory reads clearly against the canvas at a glance.
