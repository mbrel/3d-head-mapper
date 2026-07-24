import { useMemo, useRef, useState, useEffect, Suspense } from "react";
import { Canvas, useFrame, useLoader, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls, Environment } from "@react-three/drei";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DecalGeometry } from "three/examples/jsm/geometries/DecalGeometry.js";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import headUrl from "@/assets/head.glb?url";
import { HEAD_REGION_IDS, type HeadRegionId } from "@/lib/headRegions";

/* ---------- colour tokens ---------- */

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function toThreeColor(css: string): THREE.Color {
  if (typeof document === "undefined") return new THREE.Color("#7aa2ff");
  const el = document.createElement("div");
  el.style.color = css;
  document.body.appendChild(el);
  const rgb = getComputedStyle(el).color;
  document.body.removeChild(el);
  const m = rgb.match(/rgba?\(([^)]+)\)/);
  if (!m) return new THREE.Color("#7aa2ff");
  const [r, g, b] = m[1].split(",").map((s) => parseFloat(s.trim()) / 255);
  return new THREE.Color(r, g, b);
}

function useTokens() {
  return useMemo(
    () => ({
      line: toThreeColor(cssVar("--head-line", "oklch(0.72 0.03 255)")),
      lineStrong: toThreeColor(cssVar("--head-line-strong", "oklch(0.55 0.04 255)")),
      // Converted sRGB -> linear so the CSS hex is reproduced faithfully by
      // the lit material. (toThreeColor feeds sRGB-encoded components into
      // a linear-space constructor — fine for the unlit line/selected
      // colors whose look was tuned as-rendered, but the skin tone needs
      // to land exactly as designed.)
      base: toThreeColor(cssVar("--surface", "oklch(0.94 0.015 255)")).convertSRGBToLinear(),
      selected: toThreeColor(cssVar("--head-selected", "oklch(0.66 0.19 258)")),
    }),
    [],
  );
}

/**
 * Fake-subsurface patch for the skin material ("wrap lighting"): real skin
 * scatters light inside itself, so the light-to-shadow boundary is soft and
 * picks up a faint warm tint (light that traveled through tissue). A plain
 * Lambert surface clamps light off at 90 deg — that hard falloff is the
 * single biggest "this is a 3D model" tell. This patch lets diffuse light
 * wrap past the terminator and warms the transition zone slightly. Specular
 * and sheen keep their true geometry-based response (only diffuse wraps).
 */
function skinShaderPatch(shader: { fragmentShader: string }) {
  shader.fragmentShader = shader.fragmentShader.replace(
    "reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution );",
    /* glsl */ `
	{
		const float skinWrap = 0.12;
		float wrapNL = saturate( ( dot( geometryNormal, directLight.direction ) + skinWrap ) / ( 1.0 + skinWrap ) );
		vec3 wrapIrradiance = wrapNL * directLight.color;
		#ifdef USE_SHEEN
			wrapIrradiance *= sheenEnergyComp;
		#endif
		float terminator = wrapNL * ( 1.0 - wrapNL ) * 4.0;
		vec3 sssTint = mix( vec3( 1.0 ), vec3( 1.05, 0.965, 0.93 ), terminator * 0.55 );
		reflectedLight.directDiffuse += wrapIrradiance * sssTint * BRDF_Lambert( material.diffuseContribution );
	}
`,
  );
}

/* ---------- build the full head geometry ---------- */

type BuiltHead = {
  full: THREE.BufferGeometry;                        // whole head+neck for base + edges
  surface: THREE.Mesh;                               // mesh used as decal target
  regions: Record<HeadRegionId, RegionDecal | null>;
  bounds: { yTop: number; yBot: number; xMax: number };
};

/**
 * A region rendered as two surface-projected decals: one for the outline
 * (always visible, thin), one for the fill (visible only on hover/selected).
 * Both share the same 2D contour so the visible shape and the hit area match.
 */
type RegionDecal = {
  outlineGeom: THREE.BufferGeometry;
  fillGeom: THREE.BufferGeometry;
  outlineTex: THREE.CanvasTexture;
  fillTex: THREE.CanvasTexture;
  /** Same contour used to draw the texture — kept so pointer hit-testing can
      check "is this click actually inside the drawn shape", not just inside
      the (much bigger) projector box. */
  contour: THREE.Vector2[];
};

/**
 * Standard ray-casting point-in-polygon test, in the same normalized [-1, 1]
 * contour space the region shapes are authored in.
 */
function pointInPolygon(x: number, y: number, poly: THREE.Vector2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Normalize a loaded face mesh into head-local space (+Y up, +Z forward,
 * centred at origin, height ≈ 1.6) and return it plus the anatomical bounds.
 */
function buildHead(faceRaw: THREE.BufferGeometry): BuiltHead {
  const face = faceRaw.clone();
  face.computeBoundingBox();
  const bb = face.boundingBox!;
  const cx = (bb.min.x + bb.max.x) / 2;
  const cy = (bb.min.y + bb.max.y) / 2;
  const cz = (bb.min.z + bb.max.z) / 2;
  const height = bb.max.y - bb.min.y;
  const scale = 1.6 / height;
  face.translate(-cx, -cy, -cz);
  face.scale(scale, scale, scale);
  face.computeBoundingBox();
  const nb = face.boundingBox!;

  const yTop = nb.max.y;
  const yBot = nb.min.y;
  const xMax = Math.max(Math.abs(nb.min.x), Math.abs(nb.max.x));

  // `face` arrives already indexed with smooth per-vertex normals computed
  // (see useHeadGeometry) — the translate/scale above is uniform, so it
  // doesn't invalidate normal directions and there's no need to recompute
  // them here. Deliberately NOT calling toNonIndexed()/computeVertexNormals()
  // again: that would flatten the smooth shading back into per-face facets,
  // which is exactly the "faceted, not sculptural" look we're trying to move
  // away from now that the head uses a real lit material.
  const full = face;

  // The Mesh wrapper is only used as a raycast target (for both anchor
  // discovery and DecalGeometry). It never gets added to the scene here.
  const surface = new THREE.Mesh(full);
  surface.updateMatrixWorld(true);

  const regions = buildRegionDecals(surface, { yTop, yBot, xMax });

  return { full, surface, regions, bounds: { yTop, yBot, xMax } };
}

/* ---------- region decals ---------- */

/**
 * A region definition. The 2D `contour` (in normalized [-1, 1] space) is the
 * intentional shape of the region — completely independent of the head mesh
 * triangulation. It gets rasterized to a canvas alpha mask and projected onto
 * the head via THREE.DecalGeometry.
 */
type RegionDef = {
  id: HeadRegionId;
  /** World-space point the projector aims at (roughly on/near the surface). */
  anchor: THREE.Vector3;
  /** Direction the projector looks along (into the surface). */
  direction: THREE.Vector3;
  /** In-plane "up" for the decal (defines rotation of the contour). */
  up: THREE.Vector3;
  /** World-space width, height and depth of the projector box. */
  size: THREE.Vector3;
  /** Closed polygon in normalized [-1, 1] × [-1, 1] space. */
  contour: THREE.Vector2[];
};

/**
 * Freehand-looking closed contour: place K anchor points around an ellipse of
 * half-extents (halfW, halfH), jitter each anchor's radius deterministically
 * from `seed`, then smooth through them with a closed Catmull-Rom curve.
 * Result is a soft, uneven-but-continuous loop — no straight edges, no
 * uniform corners, always closed.
 *
 * - `taper` squeezes the top and expands the bottom (jaw shape).
 * - `mirror` flips anchor X so left/right regions read as true mirrors.
 */
function organicBlob(
  halfW: number,
  halfH: number,
  seed = 0,
  opts: { wobble?: number; taper?: number; mirror?: boolean; anchors?: number; n?: number } = {},
): THREE.Vector2[] {
  const K = opts.anchors ?? 8;
  const wobble = opts.wobble ?? 0.09;
  const taper = opts.taper ?? 0;
  const mirror = opts.mirror ?? false;
  const n = opts.n ?? 72;
  const rand = (i: number) => {
    const s = Math.sin((seed + 1) * 12.9898 + i * 78.233) * 43758.5453;
    return s - Math.floor(s);
  };
  const anchors: THREE.Vector3[] = [];
  for (let i = 0; i < K; i++) {
    const a = (i / K) * Math.PI * 2;
    const r = 1 + (rand(i) - 0.5) * 2 * wobble;
    // taper > 0: narrow at top (sin(a)=1), wide at bottom (sin(a)=-1)
    const xScale = 1 - taper * Math.sin(a);
    let x = Math.cos(a) * halfW * r * xScale;
    const y = Math.sin(a) * halfH * r;
    if (mirror) x = -x;
    anchors.push(new THREE.Vector3(x, y, 0));
  }
  const curve = new THREE.CatmullRomCurve3(anchors, true, "catmullrom", 0.5);
  const pts3 = curve.getPoints(n);
  return pts3.map((p) => new THREE.Vector2(p.x, p.y));
}

/**
 * Find where a ray from `from` toward `toward` first hits the head surface,
 * pushed slightly outward along the face normal. Falls back to the target
 * point if the ray misses (should not happen for well-placed projectors).
 */
function anchorOnSurface(
  surface: THREE.Mesh,
  from: THREE.Vector3,
  toward: THREE.Vector3,
): THREE.Vector3 {
  const dir = new THREE.Vector3().subVectors(toward, from).normalize();
  const rc = new THREE.Raycaster(from, dir, 0, 20);
  const hits = rc.intersectObject(surface, false);
  if (hits.length > 0) return hits[0].point.clone();
  return toward.clone();
}

function buildRegionDecals(
  surface: THREE.Mesh,
  b: { yTop: number; yBot: number; xMax: number },
): Record<HeadRegionId, RegionDecal | null> {
  const H = b.yTop - b.yBot;
  const W = b.xMax;
  const Y = (t: number) => b.yTop - H * t; // 0 = top, 1 = bottom
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  // Each entry: aim ray from `from` -> `toward`, use `direction` as the
  // projector -Z, `up` as the projector Y. Size is world-space box extents.
  const defs: Array<{
    id: HeadRegionId;
    from: THREE.Vector3;
    toward: THREE.Vector3;
    direction: THREE.Vector3;
    up: THREE.Vector3;
    size: THREE.Vector3;
    contour: THREE.Vector2[];
  }> = [
    {
      id: "forehead",
      from:    V(0, Y(0.18), W * 4),
      toward:  V(0, Y(0.18), 0),
      direction: V(0, 0, -1),
      up:        V(0, 1, 0),
      // Depth pulled back in (1.2W -> 1.0W) — deep enough to keep the contour
      // from clipping, but the old 1.2W was starting to reach far enough to
      // risk picking up surface on the far side of the head.
      size:      V(W * 0.82, H * 0.22, W * 1.0),
      contour:   organicBlob(0.72, 0.66, 1),
    },
    {
      id: "crown",
      from:    V(0, W * 6, 0),
      toward:  V(0, b.yTop, 0),
      direction: V(0, -1, 0),
      up:        V(0, 0, -1),
      size:      V(W * 0.72, W * 0.78, H * 0.5),
      contour:   organicBlob(0.75, 0.7, 2),
    },
    {
      id: "back_head_upper",
      from:    V(0, Y(0.25), -W * 4),
      toward:  V(0, Y(0.25), 0),
      direction: V(0, 0, 1),
      up:        V(0, 1, 0),
      // Depth pulled back in (1.4W -> 1.1W), same reasoning as forehead.
      size:      V(W * 0.7, H * 0.3, W * 1.1),
      contour:   organicBlob(0.72, 0.72, 3),
    },
    {
      id: "back_head_lower",
      from:    V(0, Y(0.47), -W * 4),
      toward:  V(0, Y(0.47), 0),
      direction: V(0, 0, 1),
      up:        V(0, 1, 0),
      // Depth 1.1W -> 0.7W: at 1.1W the box reached through to the throat
      // and its stroke was partly drawn on far-side fragments. Audited:
      // closed at 0.7W with far-side capture down to 2%.
      size:      V(W * 0.68, H * 0.3, W * 0.7),
      contour:   organicBlob(0.72, 0.68, 4),
    },
  ];

  for (const side of [1, -1] as const) {
    // Temple — pulled top down (Y0.18 -> Y0.20) so it doesn't collide with
    // the eye region's new outward position. Depth pulled back in (1.8W ->
    // 1.0W) — 1.8W was very likely deep enough to reach past the skull's
    // own width and pick up surface on the opposite side (the same
    // "punches through to the other side" bug from earlier in this
    // project, just reintroduced by a different route).
    defs.push({
      id: side === 1 ? "left_temple" : "right_temple",
      from:    V(side * W * 4, Y(0.20), W * 0.125),
      toward:  V(0,             Y(0.20), W * 0.125),
      direction: V(-side, 0, 0),
      up:        V(0, 1, 0),
      // Depth 1.0W -> 0.7W: at 1.0W the box was reaching into the ear
      // geometry and picking up cartilage folds as ghost stroke fragments
      // (visible as small blue squiggles on/around the ear). Shallower box
      // keeps the temple decal on the flank of the skull only.
      size:      V(W * 0.55, H * 0.18, W * 0.7),
      contour:   organicBlob(0.72, 0.72, 5, { mirror: side === -1 }),
    });
  }

  for (const side of [1, -1] as const) {
    // Jaw — asymmetric taper preserves the mandible feel: narrow at the
    // joint (top), wider at the chin (bottom). Tilt 0.18 -> 0.7: with a
    // near-frontal projector the lateral third of the contour fell past the
    // head's silhouette (no surface at all there from that viewpoint), which
    // rendered as an open outline — audited via scripts, 34% of the stroke
    // had no geometry under it; depth increases made it worse (far-side
    // capture), more tilt closes it fully at depth 1.0.
    defs.push({
      id: side === 1 ? "left_jaw" : "right_jaw",
      from:    V(side * W * 2.2, Y(0.50), W * 2.5),
      toward:  V(side * W * 0.38, Y(0.50), W * 0.36),
      direction: new THREE.Vector3(-side * 0.7, 0, -1).normalize(),
      up:        V(0, 1, 0),
      size:      V(W * 0.6, H * 0.26, W * 1.0),
      contour:   organicBlob(0.6, 0.66, 7, { taper: 0.22, mirror: side === -1 }),
    });
  }

  for (const side of [1, -1] as const) {
    defs.push({
      id: side === 1 ? "left_neck" : "right_neck",
      from:    V(side * W * 1.0, Y(0.72), W * 3),
      toward:  V(side * W * 0.17, Y(0.72), 0),
      direction: new THREE.Vector3(-side * 0.35, 0, -1).normalize(),
      up:        V(0, 1, 0),
      // Depth 1.0W -> 0.6W: at 1.0W the box spanned the whole neck cylinder,
      // so the decal wrapped clean around to the back and showed there as a
      // ghost — and because a cylinder's far side is CONNECTED around the
      // side, the anchor-component culling in makeDecal can't remove it.
      // The shallower box severs that connection; audited: outline stays
      // fully closed and far-side capture drops 16% -> 0%.
      // Depth 0.6W -> 0.42W: at 0.6W the box occasionally reached across
      // the neck's mid-line and left a small mirrored wedge fragment
      // inside the opposite neck region. Anchor-component culling can't
      // remove it (the neck cylinder is connected around the side).
      size:      V(W * 0.32, H * 0.3, W * 0.42),
      contour:   organicBlob(0.7, 0.78, 9, { mirror: side === -1 }),
    });
  }

  for (const side of [1, -1] as const) {
    // Tilt 0.3 -> 0.7: same silhouette problem (and fix) as the jaw — the
    // upper-lateral arc of the stroke fell past the neck's silhouette from
    // a near-straight-behind projector. At 0.7 the audit shows both sides
    // fully closed AND far-side capture drops from 15-17% to 2%.
    defs.push({
      id: side === 1 ? "left_cervical" : "right_cervical",
      from:    V(side * W * 1.0, Y(0.72), -W * 3),
      toward:  V(side * W * 0.16, Y(0.72), W * 0.18),
      direction: new THREE.Vector3(-side * 0.7, 0, 1).normalize(),
      up:        V(0, 1, 0),
      size:      V(W * 0.45, H * 0.3, W * 1.0),
      contour:   organicBlob(0.7, 0.78, 11, { mirror: side === -1 }),
    });
  }

  // Left/right eye x-offsets are independently tuned, NOT mirrored — this
  // mesh is an asymmetric real scan, and the left orbital-temple edge
  // curves more steeply than the right, so the same offset drapes
  // differently on each side. 0.19/0.19 (perfectly symmetric) sat the left
  // eye too far medial (not actually over the eye); 0.22 (the original,
  // pre-audit value) was too far lateral and draped over the curving edge,
  // reading as oversized. 0.205 is the middle ground, verified visually.
  // Left eye nudged outward (0.205 -> 0.218) so it centers on the orbital
  // rim instead of drifting medially onto the nose bridge. Right stays at
  // 0.19 — this is an asymmetric scan and the right orbital sits closer to
  // the mid-line than the left.
  const EYE_X_LEFT = 0.218;
  const EYE_X_RIGHT = 0.19;
  for (const side of [1, -1] as const) {
    const eyeX = side === 1 ? EYE_X_LEFT : EYE_X_RIGHT;
    defs.push({
      id: side === 1 ? "left_eye" : "right_eye",
      from:    V(side * W * eyeX, Y(0.28), W * 4),
      toward:  V(side * W * eyeX, Y(0.28), 0),
      direction: V(0, 0, -1),
      up:        V(0, 1, 0),
      size:      V(W * 0.26, H * 0.16, W * 0.9),
      contour:   organicBlob(0.70, 0.66, 13, { mirror: side === -1 }),
    });
  }

  const out: Record<HeadRegionId, RegionDecal | null> = {
    forehead: null, left_temple: null, right_temple: null,
    left_eye: null, right_eye: null,
    left_jaw: null, right_jaw: null, left_neck: null, right_neck: null,
    left_cervical: null, right_cervical: null,
    crown: null, back_head_upper: null, back_head_lower: null,
  };

  // Each region's anchor comes from its own independent raycast — this mesh
  // is an asymmetric real scan, so left/right pairs are tuned per-side
  // (e.g. EYE_X_LEFT/EYE_X_RIGHT above) rather than forced to mirror one
  // another's anchor position.
  const anchors = new Map<HeadRegionId, THREE.Vector3>();
  for (const def of defs) {
    anchors.set(def.id, anchorOnSurface(surface, def.from, def.toward));
  }

  for (const def of defs) {
    const anchor = anchors.get(def.id)!;
    out[def.id] = makeDecal(surface, {
      id: def.id,
      anchor,
      direction: def.direction.clone().normalize(),
      up: def.up.clone().normalize(),
      size: def.size,
      contour: def.contour,
    });
  }
  return out;
}

function orientationEuler(direction: THREE.Vector3, up: THREE.Vector3): THREE.Euler {
  // Build a basis where local -Z looks along `direction` (i.e. local +Z is
  // -direction, matching Three's camera-style lookAt convention that
  // DecalGeometry expects).
  const zAxis = direction.clone().negate().normalize();
  const xAxis = new THREE.Vector3().crossVectors(up, zAxis).normalize();
  const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
  const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  return new THREE.Euler().setFromRotationMatrix(m);
}

/**
 * Keep only the connected component of a decal that contains the anchor.
 * DecalGeometry includes EVERY triangle inside the projector box, connected
 * or not — so a box that grazes the far side of the head (or a shoulder
 * crest behind the neck) picks up floating fragments that render as ghost
 * shapes on surfaces the region doesn't belong to. Those fragments are by
 * definition disconnected from the patch the region sits on: the surface
 * that would connect them lies outside the box. The anchor comes from a
 * raycast onto the region's own surface, so its component is the real one.
 */
function keepAnchorComponent(
  geom: THREE.BufferGeometry,
  anchor: THREE.Vector3,
): THREE.BufferGeometry {
  const pos = geom.getAttribute("position");
  const uv = geom.getAttribute("uv");
  const nrm = geom.getAttribute("normal");
  const triCount = pos.count / 3;
  if (triCount === 0) return geom;

  // union-find over triangles, joined via position-welded vertices
  const parent = Array.from({ length: triCount }, (_, i) => i);
  const find = (a: number): number => {
    while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; }
    return a;
  };
  const union = (a: number, b: number) => {
    a = find(a); b = find(b);
    if (a !== b) parent[b] = a;
  };
  const keyOf = (i: number) =>
    `${Math.round(pos.getX(i) * 1e5)},${Math.round(pos.getY(i) * 1e5)},${Math.round(pos.getZ(i) * 1e5)}`;
  const seen = new Map<string, number>();
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const kk = keyOf(t * 3 + k);
      const other = seen.get(kk);
      if (other !== undefined) union(t, other);
      else seen.set(kk, t);
    }
  }

  // the component containing the vertex nearest the anchor is the keeper
  let bestTri = 0;
  let bestD = Infinity;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const d = v.distanceToSquared(anchor);
    if (d < bestD) { bestD = d; bestTri = Math.floor(i / 3); }
  }
  const keepRoot = find(bestTri);

  const keptPos: number[] = [], keptUv: number[] = [], keptNrm: number[] = [];
  for (let t = 0; t < triCount; t++) {
    if (find(t) !== keepRoot) continue;
    for (let k = 0; k < 3; k++) {
      const i = t * 3 + k;
      keptPos.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      keptUv.push(uv.getX(i), uv.getY(i));
      if (nrm) keptNrm.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
    }
  }
  if (keptPos.length === pos.count * 3) return geom; // nothing to cull
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(keptPos, 3));
  out.setAttribute("uv", new THREE.Float32BufferAttribute(keptUv, 2));
  if (nrm) out.setAttribute("normal", new THREE.Float32BufferAttribute(keptNrm, 3));
  geom.dispose();
  return out;
}

function makeDecal(
  surface: THREE.Mesh,
  def: RegionDef,
): RegionDecal | null {
  const euler = orientationEuler(def.direction, def.up);
  // Small surface offset via polygonOffset on the material; do NOT nudge
  // the projector origin, since that would shrink the projected footprint.
  const geom = keepAnchorComponent(
    new DecalGeometry(surface, def.anchor, euler, def.size),
    def.anchor,
  );
  if (!geom.attributes.position || geom.attributes.position.count === 0) return null;

  const fillTex = drawContourTexture(def.contour, { fill: true, stroke: false });
  const outlineTex = drawContourTexture(def.contour, { fill: false, stroke: true });

  // Fill and outline use the same DecalGeometry — cheap to reuse.
  return {
    outlineGeom: geom,
    fillGeom: geom,
    outlineTex,
    fillTex,
    contour: def.contour,
  };
}

function drawContourTexture(
  contour: THREE.Vector2[],
  opts: { fill: boolean; stroke: boolean },
): THREE.CanvasTexture {
  // Resolution 1024 -> 2048: the jaw/cervical projectors are tilted
  // aggressively to keep their outlines closed on the head silhouette,
  // which stretches this flat texture unevenly across the curved surface.
  // At 1024 the stroke was resolving into a visible sawtooth on the outer
  // jaw edge; 2048 + a slightly thicker stroke + linear mipmapping smooths
  // that back into a continuous curve without touching the projection.
  const S = 2048;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, S, S);

  // Contour is in [-1, 1]. Map to [pad, S-pad] with a small padding so the
  // stroke never gets clipped by the canvas edge.
  const pad = 24;
  const toX = (u: number) => pad + ((u + 1) / 2) * (S - 2 * pad);
  // Flip Y so contour +y renders upward on the decal.
  const toY = (v: number) => S - (pad + ((v + 1) / 2) * (S - 2 * pad));

  ctx.beginPath();
  for (let i = 0; i < contour.length; i++) {
    const p = contour[i];
    const x = toX(p.x);
    const y = toY(p.y);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();

  if (opts.fill) {
    ctx.fillStyle = "#ffffff";
    ctx.fill();
  }
  if (opts.stroke) {
    ctx.lineWidth = 5;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/* ---------- React components ---------- */

function useHeadGeometry(): BuiltHead | null {
  const gltf = useLoader(GLTFLoader, headUrl);
  return useMemo(() => {
    // Collect all mesh geometries in the loaded scene, baking world transforms.
    const geoms: THREE.BufferGeometry[] = [];
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if ((m as THREE.Mesh).isMesh && m.geometry) {
        const g = m.geometry.clone();
        // Keep only position; morph targets / uv / skin data confuse the merge.
        for (const k of Object.keys(g.attributes)) {
          if (k !== "position") g.deleteAttribute(k);
        }
        if (g.index) g.deleteAttribute("normal");
        g.applyMatrix4(m.matrixWorld);
        geoms.push(g.toNonIndexed());
      }
    });
    if (geoms.length === 0) return null;
    // Merge just positions, then recompute normals.
    let total = 0;
    for (const g of geoms) total += g.attributes.position.count;
    const positions = new Float32Array(total * 3);
    let off = 0;
    for (const g of geoms) {
      const arr = g.attributes.position.array as ArrayLike<number>;
      for (let i = 0; i < arr.length; i++) positions[off * 3 + i] = arr[i];
      off += g.attributes.position.count;
    }
    const rawFace = new THREE.BufferGeometry();
    rawFace.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    // Weld coincident vertices (including seams between the GLTF's separate
    // sub-meshes) into an indexed geometry, THEN compute normals — a
    // non-indexed triangle soup has no shared vertices, so normals computed
    // on it are flat per-face (faceted look under real lighting). Welding
    // first gives smooth, averaged normals across shared vertices instead.
    const face = mergeVertices(rawFace);
    face.computeVertexNormals();
    return buildHead(face);
  }, [gltf]);
}

type RegionMeshProps = {
  id: HeadRegionId;
  decal: RegionDecal;
  selected: boolean;
  onToggle: (id: HeadRegionId) => void;
  selectedColor: THREE.Color;
  lineColor: THREE.Color;
};

function RegionMesh({
  id, decal, selected, onToggle, selectedColor, lineColor,
}: RegionMeshProps) {
  const fillMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const outlineMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const [hovered, setHovered] = useState(false);

  useFrame(() => {
    const fill = fillMatRef.current;
    const line = outlineMatRef.current;
    if (fill) {
      if (selected) {
        // Flat, static fill matching Headache Tracker's HEAD_AREA_SELECTED
        // (var(--intensity-3), i.e. the brand blue at 30% opacity) — no pulse.
        fill.color.copy(selectedColor);
        fill.opacity = 0.3;
      } else if (hovered) {
        fill.color.copy(selectedColor);
        fill.opacity = 0.22;
      } else {
        fill.opacity = 0;
      }
    }
    if (line) {
      if (selected || hovered) {
        line.color.copy(selectedColor);
        line.opacity = 0.95;
      } else {
        line.color.copy(lineColor);
        line.opacity = 0.55;
      }
    }
  });

  return (
    <group>
      {/* Fill decal — surface-projected, tinted, alpha from contour.
          Hit-testing is pixel-accurate against the actual drawn contour
          (via decal.contour + event.uv), not just "inside the projector
          box" — the box is deliberately bigger than the visible shape (so
          the outline doesn't clip on curved surfaces), and neighboring
          regions' boxes overlap, so without this check a click could
          register on whichever region's box is physically closest to the
          camera even when its own shape doesn't cover that point. When a
          point isn't inside this region's shape, propagation is left alone
          so the event can still reach a farther-but-actually-visible region
          underneath. */}
      <mesh
        geometry={decal.fillGeom}
        renderOrder={4}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => {
          if (!e.uv) return;
          const inside = pointInPolygon(e.uv.x * 2 - 1, e.uv.y * 2 - 1, decal.contour);
          if (inside) {
            e.stopPropagation();
            if (!hovered) {
              setHovered(true);
              document.body.style.cursor = "pointer";
            }
          } else if (hovered) {
            setHovered(false);
            document.body.style.cursor = "";
          }
        }}
        onPointerOut={() => {
          setHovered(false);
          document.body.style.cursor = "";
        }}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          if (!e.uv) return;
          const inside = pointInPolygon(e.uv.x * 2 - 1, e.uv.y * 2 - 1, decal.contour);
          if (!inside) return;
          e.stopPropagation();
          onToggle(id);
        }}
      >
        <meshBasicMaterial
          ref={fillMatRef}
          map={decal.fillTex}
          transparent
          opacity={0}
          depthTest
          depthWrite={false}
          polygonOffset
          polygonOffsetFactor={-4}
          polygonOffsetUnits={-4}
          alphaTest={0.05}
          side={THREE.FrontSide}
          toneMapped={false}
        />
      </mesh>
      {/* Outline decal — always visible, thin stroke from same contour. */}
      <mesh geometry={decal.outlineGeom} raycast={() => null} renderOrder={5}>
        <meshBasicMaterial
          ref={outlineMatRef}
          map={decal.outlineTex}
          transparent
          opacity={0.55}
          depthTest
          depthWrite={false}
          polygonOffset
          polygonOffsetFactor={-6}
          polygonOffsetUnits={-6}
          alphaTest={0.05}
          side={THREE.FrontSide}
          toneMapped={false}
        />
      </mesh>
    </group>
  );
}

type HeadContentProps = {
  selected: HeadRegionId[];
  onToggle: (id: HeadRegionId) => void;
};

function HeadMesh({ selected, onToggle }: HeadContentProps) {
  const tokens = useTokens();
  const built = useHeadGeometry();
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const edges = useMemo(
    // Angle threshold raised 18deg -> 29deg to prune minor surface creases and
    // keep only the structurally important lines, so the base drawing reads
    // as fewer, more deliberate strokes instead of a busy wireframe.
    () => (built ? new THREE.EdgesGeometry(built.full, 29) : null),
    [built],
  );

  useEffect(() => {
    return () => {
      edges?.dispose();
      if (built) {
        built.full.dispose();
        for (const g of Object.values(built.regions)) {
          if (!g) continue;
          g.fillGeom.dispose();
          if (g.outlineGeom !== g.fillGeom) g.outlineGeom.dispose();
          g.fillTex.dispose();
          g.outlineTex.dispose();
        }
      }
    };
  }, [built, edges]);

  if (!built) return null;

  return (
    <group rotation={[0, 0, 0]}>
      {/* Base surface — switched from flat/unlit to a real lit material so
          the head's own curvature (eye sockets, under the nose/jaw, down
          the neck) reads as soft, sculptural shading under the scene lights
          below, instead of a flat graphic silhouette. Fully opaque (not
          `transparent`) so it renders in the normal opaque pass and reliably
          occludes anything behind it — the old `transparent` flag relied on
          renderOrder alone for correct occlusion, which is less robust.
          The sketch linework and region decals below are untouched and stay
          flat/unlit on top of this. */}
      <mesh geometry={built.full} raycast={() => null}>
        {/* Idealized-skin material — "is this skin or porcelain?" on purpose:
            - roughness 0.85 gives a matte, eggshell-ceramic finish.
            - sheen fakes the velvet response of peach fuzz at grazing
              angles — the subtle bright edge real faces have.
            - skinShaderPatch (wrap diffuse + warm terminator) supplies the
              "alive" light response; see its docblock.
            KNOWN UNRESOLVED BUG: the face currently measures nearly flat
            (~5-8/255 brightness variation across forehead/cheek/jaw/temple,
            verified by pixel-sampling actual renders, not eyeballing) no
            matter how the light ratios below are tuned. Ruled out so far,
            each via isolated testing: the env map's ambient contribution
            (tested at envMapIntensity 0 - 0.45, no change), tone mapping
            (tested with it fully disabled - still flat, and clips to near-
            white, meaning the raw pre-tonemap light budget itself is
            already too flat/bright), and hemisphere/hard ambient (zeroed
            entirely - still flat). NOT yet tested: skinShaderPatch itself
            (onBeforeCompile below) — it's the one variable that differs
            between a single working diagnostic (one light, no ambient, no
            patch -> strong correct shading) and every flat result since.
            Next step for whoever picks this up: remove onBeforeCompile,
            re-measure with real pixel sampling before touching any light
            numbers again. */}
        {/* Handcrafted ceramic (warm ivory porcelain / matte alabaster).
            - High roughness → matte, no glossy resin/plastic read.
            - Very low specularIntensity + warm specularColor → highlights
              stay broad and warm, never cold/blue, never mirror-like.
            - Faint clearcoat with very high clearcoatRoughness → the soft,
              finely-sanded ceramic "veil" highlight without gloss.
            - Sheen kept extremely subtle for a breathing silhouette edge
              (no shiny rim). Warm sheenColor keeps grazing tint ivory.
            - envMapIntensity low so ambient fill is soft, not reflective.
            - skinShaderPatch preserved: its wrap-diffuse softens the
              light→shadow terminator, which is exactly the long tonal
              gradient the ceramic brief asks for. */}
        {/* Warm ivory porcelain / matte alabaster.
            - roughness 0.78: matte, but not pure Lambert — leaves room for a
              broad, gentle specular so light "wraps" as a long gradient
              across the cheek/forehead instead of dying flat.
            - clearcoat 0.15 + clearcoatRoughness 0.7: the finely-sanded
              ceramic veil (very soft, no gloss).
            - sheen kept extremely low with a warm tint: subtle silhouette
              breath, never a shiny rim.
            - specular warm, restrained: highlights read ivory, never blue.
            - envMapIntensity moderate so the ambient wrap contributes soft
              tonal fill without becoming reflective.
            Note: skinShaderPatch removed — with the previous PBR shader
            variable rename it was silently flattening the diffuse response
            and killing the shading gradient across the face. */}
        <meshPhysicalMaterial
          color={tokens.base}
          roughness={0.62}
          metalness={0}
          sheen={0.04}
          sheenRoughness={0.9}
          sheenColor="#f6f5f2"
          specularIntensity={0.22}
          specularColor="#f6f5f2"
          clearcoat={0.08}
          clearcoatRoughness={0.85}
          envMapIntensity={0.65}
        />
      </mesh>
      {/* Anatomical contour lines. Hierarchy now comes from color (desaturated
          gray vs. blue), not opacity alone, so this can stay legible at 0.58
          instead of being dimmed into illegibility. */}
      {edges && (
        <lineSegments geometry={edges} renderOrder={2} raycast={() => null}>
          <lineBasicMaterial color={tokens.lineStrong} transparent opacity={0.58} toneMapped={false} />
        </lineSegments>
      )}
      {/* Selectable regions on the actual head surface */}
      {HEAD_REGION_IDS.map((id) => {
        const d = built.regions[id];
        if (!d) return null;
        return (
          <RegionMesh
            key={id}
            id={id}
            decal={d}
            selected={selectedSet.has(id)}
            onToggle={onToggle}
            selectedColor={tokens.selected}
            lineColor={tokens.lineStrong}
          />
        );
      })}
    </group>
  );
}

function Fallback() {
  return null;
}

export function Head3D({ selected, onToggle }: HeadContentProps) {
  return (
    <div className="w-full h-full">
      <Canvas
        // Eased back from the previous pass (0.35/2.6/fov30) — that crop was
        // cutting off the neck/cervical selectable regions at the bottom
        // edge. This keeps the full neck in frame while still pushing most
        // of the shoulder blob below it.
        // Pulled in (z 2.9 -> 2.35) so the shoulders/torso extend past the
        // canvas edges and the head/upper neck fill the composition. Angle
        // and target unchanged.
        camera={{ position: [0, 0.2, 2.35], fov: 32 }}
        dpr={[1, 2]}
        // ACES + moderate exposure. See the KNOWN UNRESOLVED BUG note on the
        // material above — this combination still measures flat via pixel
        // sampling, but is restored here (rather than left at diagnostic-
        // test values) so the model at least renders at a normal brightness
        // while that bug is unresolved.
        gl={{ toneMapping: THREE.NeutralToneMapping, toneMappingExposure: 1.0 }}
      >
        {/* Product-photography lighting: one large soft key from front-upper
            (intended to read as "large" via the wrap-diffuse shader patch
            softening the terminator, like a softbox — see the unresolved-bug
            note above for why this isn't currently working), a quiet fill so
            the far side never dies, no rim light (brief: no dramatic rim).
            Hemisphere is the primary ambient source — unlike the env map,
            it's normal-dependent (mixes sky/ground by surface-up dot
            product), so it adds a gradient instead of a flat floor. */}
        {/* Soft, neutral-warm lighting — realism should come from the
            ceramic material, not from contrast. Warm hemisphere sky and a
            slightly warmer ground bounce keep the whole object in the
            ivory family; key light is broad and gentle, fill prevents the
            shadow side from going cold. */}
        <hemisphereLight args={["#f8f8f6", "#eeece8", 0.45]} />
        <directionalLight position={[2.6, 3, 1.8]} intensity={1.05} color="#ffffff" />
        <directionalLight position={[-2.5, 0.6, 2.2]} intensity={0.3} color="#f6f5f2" />
        <Suspense fallback={<Fallback />}>
          {/* Procedural environment (a plain white enclosing sphere baked
              into an env map) instead of an HDRI preset — presets fetch from
              an external CDN, which a browser ad-blocker/privacy extension
              can silently block, taking down the whole canvas with it. This
              gives the same "lit from all around" soft ambient fill with no
              network dependency at all. */}
          <Environment resolution={128}>
            <mesh scale={50}>
              <sphereGeometry args={[1, 32, 32]} />
              <meshBasicMaterial color="#f4f3ef" side={THREE.BackSide} />
            </mesh>
          </Environment>
          <HeadMesh selected={selected} onToggle={onToggle} />
        </Suspense>
        <OrbitControls
          // Camera + target both shifted up (was centered on the whole bust
          // including shoulders) so the composition favors the face/neck —
          // pushes the abrupt, blobby shoulder cutoff mostly below the
          // visible frame, the way a cropped bust photo would be composed,
          // without touching the underlying mesh at all.
          target={[0, 0.2, 0]}
          enablePan={false}
          enableZoom={false}
          // Tightened again (0.75pi -> 0.62pi on the bottom) — the neck's
          // raw cut-off base was still visible at 0.75pi. There's no
          // selectable region down there anyway.
          minPolarAngle={Math.PI * 0.2}
          maxPolarAngle={Math.PI * 0.62}
          rotateSpeed={0.9}
        />
      </Canvas>
    </div>
  );
}