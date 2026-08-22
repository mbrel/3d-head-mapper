# Breathing and Swell — visual refinement pass

Scope: the fragment shader inside `PainPatchMesh` in `src/components/Head3D.tsx`, only the code paths gated by `uPulse` (Breathing) and `uDrift` (Swell). Diffusion and Fog output stay byte-identical — every new term is multiplied by one of those two uniforms, so when they are zero the math collapses to exactly what it produces today.

The three `TEMP FOR DEMO RECORDING` speed-ups stay as they are (not part of this pass).

## Breathing

Today the beat drives only two things: an isotropic mask zoom and a global opacity dip, both peaking on the same frame, over a flat-tinted blob with no internal texture. Five changes:

1. **Offset the opacity beat behind the scale beat.** Evaluate the heartbeat curve a second time at a slightly earlier phase and use that for the opacity dip. The expansion leads, brightness follows — an inhale, not a synchronised blink.
2. **Rim-weighted breathing.** Instead of dimming the whole region uniformly, weight the dip by distance from the core so the dense center holds steady and the outer falloff does most of the moving. Reads as pressure radiating outward.
3. **Slight directional bias on the growth.** Reuse the existing angular noise field at roughly a fifth of Swell's amplitude, so the expansion is gently lopsided rather than a perfect balloon.
4. **One very large, very slow internal gradient.** A single low-frequency noise layer with a high floor (region never dims as a whole), enough to remove the flat-sticker look without introducing visible churn.
5. **Micro warmth at the crest.** A few percent hue lift toward the highlight color at the peak of the beat, so the pulse reads as light from beneath rather than an alpha change.

## Swell

Today the boundary deforms in smooth angular lobes and the internal density is clamped so tightly (floor 0.82) that the redistribution barely registers. Five changes:

1. **Redistribute contrast, not level.** Keep the alpha floor exactly where it is; instead let the cloud field locally modulate the falloff shaping, so denser patches read denser without changing the region's overall intensity. Selection legibility and the future intensity-token mapping are unaffected.
2. **Second angular octave on the boundary noise.** A higher-frequency layer at about a third amplitude adds local pinches and bulges, so the edge strains rather than rotating as smooth lobes.
3. **Couple internal flow to boundary growth.** Bias the internal density's sampling outward while the boundary swells and let it settle back as it recedes — the difference between "shape scales, texture moves" and one viscous mass.
4. **Asymmetric release.** Use a different exponent on the falling half of the growth curve so the recede is quicker than the swell, matching the against-resistance intent the curve already claims.
5. **Edge lag during growth.** A small trailing offset on the boundary while it expands, reading as surface tension.

## Verification

Capture the Active tab on each of the four variants before and after, at pinned time, with several regions selected. Diffusion and Fog frames must diff to zero; Breathing and Swell get a visual side-by-side.
