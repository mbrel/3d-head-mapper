## Fix eye regions: bring forward, trim back, close outline

Scope: `src/components/Head3D.tsx`, eye region definition only (lines ~293–305). No other regions or files touched.

### Changes

1. **Bring the shape forward over the eye itself**
   - Anchor `x`: `±0.30 W` → `±0.22 W` so the projected shape sits over the eye/orbital rim on the face, not out on the temple.

2. **Reduce backward wrap**
   - `size.x` (in-plane width of the projector box): `0.40 W` → `0.30 W`. This narrows the horizontal footprint so the decal stops before curving around the side of the head.
   - Keep `direction: (0, 0, -1)` (front-facing projection) unchanged.

3. **Close the outline**
   - `size.z` (projector depth): `1.2 W` → `1.8 W`, matching the depth used by temple/jaw/neck regions. The current depth is too shallow, so the contour clips where the face surface falls outside the projector frustum — that is what reads as an "open" shape. Extending depth guarantees the full closed loop lands on the mesh.
   - Slightly shrink the contour envelope: `organicBlob(0.75, 0.70, …)` → `organicBlob(0.70, 0.66, …)` to keep a small safety margin inside the projector box after the size change.

### Technical detail

```text
before: from V(±0.30W, Y(0.28),  4W)  size V(0.40W, 0.16H, 1.2W)  contour organicBlob(0.75, 0.70)
after:  from V(±0.22W, Y(0.28),  4W)  size V(0.30W, 0.16H, 1.8W)  contour organicBlob(0.70, 0.66)
```

`toward` updates in lockstep with `from` on the x axis so the projection direction stays purely along −z.

### Verification

Playwright screenshots from front and 3/4 angles to confirm:
- Both eye regions sit over the eyes/brow area, not the temples.
- Outlines form a fully closed loop with no gap on the outer edge.
- No overlap with the temple regions (temples remain at Y 0.20, eyes at Y 0.28).