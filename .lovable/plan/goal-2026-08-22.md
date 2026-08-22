## Goal

Give the Active → **Fog** variant real depth: the same organic region, the same procedural fog shader character, but rendered as a shallow 3D volume whose depth axis follows the local head surface normal — not a floating blob, sphere, billboard, or generic cloud.

Nothing else changes: no other variant, no head material, no colors, no region shapes, no depth behaviour for any other effect.

## Current state (confirmed by reading `src/components/Head3D.tsx`)

- `makeDecal()` builds `decal.fillGeom` with `THREE.DecalGeometry(surface, def.anchor, orientationEuler(def.direction, def.up), def.size)`, then trims stray fragments. It carries `position`, `uv`, and `normal` attributes — so per-vertex surface normals for the mapped region already exist.
- `PainPatchMesh` renders that one geometry with a custom `ShaderMaterial` (`transparent`, `depthWrite={false}`, `depthTest`, `polygonOffset -4/-4`, `FrontSide`, `toneMapped={false}`), `renderOrder={4}`.
- The vertex shader only forwards `vUv`; the fragment shader does everything in decal UV space: `uMask` (organic contour mask, peak alpha 0.30), `fogHeightRaw(uv, t)` (shared wind, domain warp, 3 noise layers, cell-phase), a 4-tap blur, boundary fraying via `fraySample`, bump-style fake lighting from the height gradient, density/pockets, and the blue/white `fogBaseColor`/`fogHighlight` mix — all gated by `uCurrent`.

So the region footprint, mask, and fog field are all already UV-space functions. The only missing dimension is depth.

## Approach: normal-aligned slab + parallax raymarch (Fog only)

**1. Slab geometry (Fog only)**

Add a memoized `fogSlabGeom` derived from `decal.fillGeom`: the same triangles, with each vertex pushed outward along its own vertex normal by `halfThickness` (a small fraction of the head scale — roughly the depth of a shallow surface layer, tuned to be perceptible but never object-like). UVs and normals are copied unchanged, so the region's cross-section is byte-identical to the current decal footprint.

This mesh is used **only** when `variant === "current"`; every other variant keeps rendering `decal.fillGeom` exactly as today. Curved areas are handled automatically because the offset uses per-vertex normals, not one global direction.

**2. Vertex shader additions**

Pass, alongside `vUv`: the local surface normal, and a tangent basis derived from the decal's own UV axes (the same X/Y axes the decal projector used, available per-vertex via derivatives of position w.r.t. UV or by transforming the object-space view vector). From these, compute the view direction expressed in *slab space*: a 2D tangential component (in UV units) plus a normal component. This is what produces genuine parallax when the head rotates.

**3. Fragment shader: 2D field → 3D density field**

Keep every existing function untouched (`fogHeightRaw`, the blur, fray, mask, lighting, colors, breathing). Inside the `uCurrent` branch only, replace the single evaluation with a short fixed-step march (about 8–10 steps) from the slab's front face to its back face:

- At each step, offset the sample UV by `viewDirTangent * stepDepth` (the parallax offset) and evaluate the existing fog field at that UV.
- Introduce a depth coordinate `z` (0 at the outer face, 1 at the inner face) that (a) perturbs the noise phase slightly per slice so slices are not identical copies — decorrelated depth, not a stretched texture — and (b) drives a smooth density envelope that peaks near the middle of the slab and falls to zero at both faces, so there is no hard front or back surface.
- Mask and fray are evaluated per-slice at the parallax-offset UV, so the volume never expands laterally beyond the anatomical region and the fraying continues to act on the same boundary.
- Accumulate front-to-back with standard over-compositing on the existing per-slice color (the current `fogBaseColor`/`fogHighlight` mix driven by the existing fake lighting), then normalise so the total opacity lands at the same subtlety as today rather than becoming denser just because more samples were added.

Result: translucent internal structure, gradual falloff, soft variation at different depths, subtle parallax — with the same palette, motion, wind, warp and breathing as the current version.

**4. Head intersection and occlusion**

The slab is centred on the surface: geometry is offset outward by half the thickness, and the march runs inward through the surface, so the inner half is embedded in the head. Existing per-fragment settings stay as they are (`depthTest` on, `depthWrite={false}`, the existing polygonOffset), so the opaque ceramic head still occludes the genuinely hidden portions of the region. No global depth changes, no changes to any other effect's depth state, no post-processing.

**5. Guardrails**

- If, once rendered, the effect reads as a detached blob or a visible shell edge rather than fog with depth, the fix is to reduce slab thickness and strengthen the face-fade envelope — not to change the shader's visual language.
- Step count stays small and constant (no dynamic loops) to keep it cheap.

## Files touched

`src/components/Head3D.tsx` only — a new slab-geometry memo, the geometry selection in `PainPatchMesh`, small vertex-shader varyings, and the `uCurrent` branch of the fragment shader.

## Verification

Capture Playwright screenshots of Active → Fog on a curved region (temple) and a flat-ish one (forehead) at several rotations, and compare against Diffusion / Breathing / Swell plus the unselected head to confirm they are unchanged, that the fog stays inside its anatomical footprint, and that it now shows depth and parallax instead of a flat overlay.
