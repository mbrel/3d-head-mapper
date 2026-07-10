## Three small changes in `src/components/Head3D.tsx`

### 1. Neck quads end with a straight bottom line

The neck quads already have straight top and bottom edges in uv space, but the bottom projects onto the sloped shoulder area, which returns a jagged/angled bottom. Fix: raise the bottom of the neck quads so they end above the shoulder taper.

- Change `yNeckBot` from `yTop - H * 0.78` to `yTop - H * 0.68` (both left_neck and right_neck use it). This keeps the bottom edge on the cylindrical part of the neck, giving a clean straight bottom line after projection.

### 2. Move left/right jaw more to the sides

In the `left_jaw` / `right_jaw` quad, shift the four x-coordinates outward:
- top-inner: `0.14 → 0.22`
- top-outer: `0.52 → 0.62`
- bottom-outer: `0.40 → 0.50`
- bottom-inner: `0.18 → 0.28`

Anatomical position and shape preserved, just translated toward the ear.

### 3. Show regions as thin outlines by default

Right now regions are fully transparent until hover/selected — users can't tell where to click. Add a thin outline for each region drawn from its patch geometry:

- In `RegionMesh`, generate an outline once via `new THREE.EdgesGeometry(geometry, 1)` and render it as a sibling `<lineSegments>` inside the same `<mesh>` group.
- Line uses `tokens.line` at low opacity (e.g. `0.35`), `renderOrder = 3`, and `raycast: () => null` so it doesn't interfere with hit testing.
- On hover / selected the outline brightens (opacity `0.9`, colour `tokens.selected`) via the same `useFrame` loop that animates the fill.
- No change to fill opacity behaviour (still 0 when idle) — the outline alone signals clickability.

`EdgesGeometry(geom, 1)` on the projected patch produces the region's silhouette (perimeter) plus a few internal creases where the head curves sharply. That's acceptable and matches the "thin lines so users know where to click" ask. No other visual, colour, region, or logic changes.
