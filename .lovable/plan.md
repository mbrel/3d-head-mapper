## Goal
Make the "Fog" pain variant (Active tab, `current` in code) more noticeable and elegant — reading like fog/clouds billowing and drifting into the selected regions — while changing nothing else (geometry, regions, other variants, head material, colors all stay).

## Scope of change
Only the fog-specific shader math in `src/components/Head3D.tsx`, inside `PainPatchMesh`'s fragment shader (the `uCurrent`-gated branches: `fogHeightRaw`, `fogHeight`, and the `current` block in `main()`). No other variant, no geometry, no CSS tokens, no colors change. The base color (`--pain-color`) and shape (decal contour/mask) are untouched — this is purely about density, motion, and light of the fog.

## Current state (confirmed by reading the shader + screenshots)
The fog is nearly invisible because:
- `basePeak = 0.5` then multiplied by `fogDensity` (range 0.12→1.0), so average visible alpha is well under 0.25.
- Edge falloff `edgeExp = 2.7` (pow) shrinks the visible mass to a thin ring.
- `fogDensity` floor of 0.12 leaves most of the region nearly transparent (sparse wisps, not a cloud).
- Motion is slow and low-contrast; the billow barely registers as movement.
- Bump-lit shading range (0.65→1.35) is muted, so volume reads flat.

## Changes (fog-only tuning)

1. **Raise visible mass / make it read as a cloud, not a wisp**
   - `basePeak`: `0.5 → 0.72` (more present without going solid/opaque).
   - `fogDensity`: floor `0.12 → 0.38`, keep top `1.0` (`mix(0.38, 1.0, h)`) — the whole region carries visible cloud, not just sparse patches.

2. **Softer, fuller, more elegant edge**
   - `edgeExp` for current: `2.7 → 2.0` (`uCurrent * 1.7 → uCurrent * 1.0`) so the cloud fills more of the region and fades gently to nothing rather than cutting to a tight ring.

3. **More billowy, visible motion (still slow and elegant)**
   - Wind speeds in `fogHeightRaw`: `0.05 / 0.09 / 0.15 → 0.08 / 0.14 / 0.22` — drift reads more clearly but stays unhurried.
   - Rebalance layer weights toward the larger billows: `0.5 / 0.32 / 0.18 → 0.55 / 0.30 / 0.15`, and slightly raise the mid-frequency so big slow cloud shapes dominate with a touch of fine detail.
   - Keep one shared wind direction (already correct — that's what makes it read as a breeze, not churning).

4. **Stronger dimensional light for elegant volume**
   - `fogShade` range: `0.65 → 1.35` becomes `0.5 → 1.5` (`mix(0.5, 1.5, fogLit)`) so lit peaks brighten and shadowed valleys deepen — the cloud reads as having real bulk/relief.
   - Keep `fogNormal` z at `0.15` (already tuned steep enough) and the fixed light direction.

5. Leave the 4-tap blur (`fogHeight`) as-is — it already softens the field; the new density floor + wider shade range does the visibility work without re-blurring.

## Verification
After the change, re-capture the same shots (Active → Fog → Forehead, then multiple regions) via Playwright and confirm the regions now read as clearly visible, softly-billowing clouds drifting in one direction with dimensional light — and that Diffusion/Breathing/Swell and the head look identical to before.

## Risk / guardrails
- `basePeak` stays under ~0.8 so it never looks like a flat solid patch — the point is translucent fog.
- Only `uCurrent`-gated values move; `uDrift`/`uPulse` paths and the shared mask/contour are untouched, so other variants are unaffected.
- `toneMapped={false}` on the material is unchanged, so color stays as authored.
