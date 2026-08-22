## Goal

Replace only the Active "Fog" variant's rendering so it becomes a true 3D volumetric cloud occupying a volume extruded along the head's local surface normal inside each active region — instead of the current surface-projected decal shader. Nothing else changes.

## Current state (confirmed by reading `src/components/Head3D.tsx`)

- Each region is a `RegionDecal` built by `DecalGeometry` from an anchor point, a projection direction (the local surface normal), an up vector and a box size — those values exist at build time but are not currently stored on `RegionDecal`.
- All four pain variants share one mesh, `PainPatchMesh`, drawn on `decal.fillGeom` (the surface decal) with a single fragment shader. Fog is the `uCurrent`-gated branch: 2D noise treated as a fake height field, bump-lit to imply relief. It is genuinely a surface effect — no depth, no parallax.
- The region shape comes from `drawPainVolumeMask(decal.contour)`, a canvas alpha mask sampled in decal UV space.

## Change

1. **Expose the decal frame (additive only).** Store `anchor`, `xAxis`, `yAxis`, `zAxis` (the local surface normal), and `size` on `RegionDecal` where they are already computed during decal building. No existing field, geometry, or consumer changes; Selection/hover/outline paths are untouched.

2. **New component `PainFogVolume`, used only when `variant === "current"`.** In `PainPatchMesh`, when the variant is Fog, render this volume instead of the surface fill; every other variant keeps the existing mesh and shader byte-for-byte.

3. **The volume.** A unit box mesh positioned at the region anchor, rotated by the same `xAxis/yAxis/zAxis` frame the decal already uses (so its depth axis is the local surface normal and it follows local curvature per region), and scaled to the region's decal width/height with a depth of roughly 25–35% of the region width — straddling the surface: part outward, most inward into the head.

4. **Raymarched volumetric fog inside that box.**
   - Render with `side={THREE.BackSide}`, `depthWrite={false}`, `depthTest` on, `transparent`, `toneMapped={false}`; the opaque head therefore occludes the part of the volume that lies behind the skin, which is what makes it read as embedded.
   - The vertex shader passes local-space position and camera position in local space; the fragment shader marches ~24–32 steps from the fragment's local position toward the camera through the box.
   - Density at each sample = 3D value noise (a proper `hash3`/trilinear-interpolated fBm, 3 octaves, drifting slowly on one shared wind direction) multiplied by:
     - **region containment**: the existing mask texture sampled at the sample's (x, y) in the decal's tangent plane — the same alpha mask, same contour, so the silhouette matches exactly;
     - **depth falloff**: a smooth window along the normal axis so density fades to zero at both the outer and inner faces — no hard extruded walls;
     - **edge falloff**: mask alpha raised to a soft exponent so it thins toward the boundary.
   - Accumulate front-to-back with standard emission/absorption; the shading uses the existing fog color derivation (`uColor` mixed slightly toward white) and a gentle depth-based self-shadow so far samples read darker/denser than near ones.
   - Output alpha capped at the current fog's peak level so overall intensity, color and softness match today's look.

5. **Animation plumbing unchanged.** Same `uTime`/`uPhase` seed offsets and the same `animate` gate, so Aggregation still freezes to a per-region-distinct still frame.

## Explicitly unchanged

Head geometry, material, lighting, camera, tone mapping, region definitions/coordinates, decal building rules, outlines, hover/selection behaviour, Diffusion / Breathing / Swell, all UI and tokens.

## Verification

Playwright: Active → Fog, select forehead plus a curved region (temple, back of head), capture at two slightly different orbit angles and confirm parallax/depth inside the region and that the silhouette still matches the mapped region. Then switch through Diffusion / Breathing / Swell and Selection to confirm they are pixel-identical to before.

## Risks

- Fill cost: raymarching per active region. Mitigated with a modest step count and small boxes; regions are small on screen.
- Blending order between multiple overlapping active volumes — accepted, matches how the current overlapping decals already blend.
