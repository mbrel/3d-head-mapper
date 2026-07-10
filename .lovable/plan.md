## Root cause

`quadToSurfacePatch` in `src/components/Head3D.tsx` builds each region by raycasting a grid of points from a plane onto the head. For grid points whose ray misses the mesh (corners of the quad that sit outside the head silhouette), the code falls back to the planar position:

```
} else {
  point = planar;   // <- this is on the far projection plane, in empty space
}
```

Those fallback vertices sit on the flat projection plane (e.g. `zBackPlane = -W*1.2`, `yAbove = yTop+H*0.10`, `zFrontPlane = W*1.2`), which is why:

- **Back of head** shows large flat planes behind the skull — corners of the back quad miss the mesh and fall back to `z = -W*1.2`.
- **Crown** shows spikes/strips above and through the head — corners of the top quad miss and fall back to `y = yTop+H*0.10`, then triangles connect surface hits to those floating points.
- **Right neck** shows a vertical plane in front of the neck — quad corners at `x = ±W*0.32` miss the narrow neck and fall back to `z = zFrontPlane`.

Forehead, temples and jaw don't exhibit this because their quads sit fully inside the head silhouette, so every grid ray hits.

## Fix — surface-only projection (single-helper change)

Change ONLY `quadToSurfacePatch`. No region quads, thresholds, mapping, colours, states, camera or selection logic are touched.

1. Replace the planar fallback with a miss marker: when the raycast returns no hit, record that grid cell as `null` instead of pushing a point on the projection plane.
2. When tessellating the grid into triangles, emit a triangle only if all three of its vertices are surface hits. Any triangle touching a missed vertex is skipped, so no polygon can leave the head/neck surface.
3. Keep the existing hit handling unchanged: use `h.point` offset by `h.face.normal * 0.006` to stay flush with the surface and avoid z-fighting.
4. Keep the grid resolution (`N = 18`) so the silhouette of each region still follows its quad edges closely — corners that fall outside the head just get clipped instead of floating.

Result:
- Back of head, Crown and Right neck no longer emit any face that leaves the model surface; their footprint becomes the intersection of the current quad with the head silhouette.
- Forehead, temples, jaw, left neck, left/right jaw remain visually identical because every grid ray already hits — nothing to skip.
- Hit area, hover highlight and selected fill remain aligned with the visible region because the same geometry drives all three.

## Verification

- Load `/`, rotate the head 360° (front, both profiles, top, back, three-quarter views).
- Confirm Back of head sits flush against the rear cranium with no flat panels behind it.
- Confirm Crown sits as a cap on top of the head with no strips or spikes above or through it.
- Confirm Right neck stays on the neck cylinder with no vertical plane floating in front.
- Confirm the other six regions look unchanged and remain clickable in the same spots.

## Files touched

- `src/components/Head3D.tsx` — modify only `quadToSurfacePatch`.
