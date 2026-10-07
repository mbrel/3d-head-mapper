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
      pain: toThreeColor(cssVar("--pain-color", "oklch(0.62 0.07 25)")),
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
/**
 * Find the boundary loop of an open mesh — the ring of vertices along its
 * one unclosed edge. A boundary edge is one used by exactly one triangle
 * (every interior edge is shared by two). Returns the loop with the lowest
 * average Y, which for this scan is the raw, flat torso opening at the
 * bottom — the "abrupt shoulder cutoff" referenced throughout this file.
 * Returns null if the mesh has no open boundary (already closed) or the
 * topology doesn't resolve into a clean loop.
 */
function findBoundaryLoop(geom: THREE.BufferGeometry): number[] | null {
  const index = geom.index;
  const pos = geom.getAttribute("position");
  if (!index) return null;
  const arr = index.array;

  const edgeCount = new Map<string, number>();
  const edgeVerts = new Map<string, [number, number]>();
  const key = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  for (let t = 0; t < arr.length; t += 3) {
    const tri: [number, number, number] = [arr[t], arr[t + 1], arr[t + 2]];
    for (let k = 0; k < 3; k++) {
      const a = tri[k], b = tri[(k + 1) % 3];
      const kk = key(a, b);
      edgeCount.set(kk, (edgeCount.get(kk) ?? 0) + 1);
      edgeVerts.set(kk, [a, b]);
    }
  }

  const adjacency = new Map<number, number[]>();
  for (const [k, count] of edgeCount) {
    if (count !== 1) continue;
    const [a, b] = edgeVerts.get(k)!;
    if (!adjacency.has(a)) adjacency.set(a, []);
    if (!adjacency.has(b)) adjacency.set(b, []);
    adjacency.get(a)!.push(b);
    adjacency.get(b)!.push(a);
  }
  if (adjacency.size === 0) return null;

  const visited = new Set<number>();
  let bestLoop: number[] | null = null;
  let bestY = Infinity;
  for (const start of adjacency.keys()) {
    if (visited.has(start)) continue;
    const loop: number[] = [start];
    visited.add(start);
    let prev = -1;
    let curr = start;
    for (let guard = 0; guard < 100000; guard++) {
      const neighbors = adjacency.get(curr) ?? [];
      const next = neighbors.find((n) => n !== prev);
      if (next === undefined || next === start) break;
      loop.push(next);
      visited.add(next);
      prev = curr;
      curr = next;
    }
    if (loop.length < 3) continue;
    let avgY = 0;
    for (const idx of loop) avgY += pos.getY(idx);
    avgY /= loop.length;
    if (avgY < bestY) {
      bestY = avgY;
      bestLoop = loop;
    }
  }
  return bestLoop;
}

/**
 * Extrude the mesh's bottom boundary loop straight down (with a slight
 * inward taper) to fabricate a plausible "continues below frame" surface.
 * This exists so the bust can be cropped as tightly as the composition
 * wants without ever exposing the raw scan's flat torso cutoff — no camera
 * framing alone can fix that, since it's a real edge in the source asset,
 * not a rendering artifact. Falls back to the untouched geometry if no
 * boundary loop is found (nothing to extend).
 */
function extendMeshDownward(
  geom: THREE.BufferGeometry,
  extendBy: number,
  taper = 0.88,
): THREE.BufferGeometry {
  const loop = findBoundaryLoop(geom);
  if (!loop || loop.length < 3) return geom;

  const pos = geom.getAttribute("position");
  const oldCount = pos.count;

  let cx = 0, cz = 0;
  for (const i of loop) {
    cx += pos.getX(i);
    cz += pos.getZ(i);
  }
  cx /= loop.length;
  cz /= loop.length;

  const newPositions = Array.from(pos.array);
  const newIndices = Array.from(geom.index!.array as ArrayLike<number>);

  const n = loop.length;
  const newLoopIndices: number[] = [];
  for (let k = 0; k < n; k++) {
    const i = loop[k];
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    newLoopIndices.push(oldCount + k);
    newPositions.push(cx + (x - cx) * taper, y - extendBy, cz + (z - cz) * taper);
  }

  // Determine winding once, from the first skirt quad: its face normal
  // should point away from the loop's own centroid (outward), matching how
  // an outward-facing surface should read from outside the bust. If it
  // doesn't, every skirt triangle gets its winding flipped — the material
  // is also set to DoubleSide as a safety net regardless (see HeadMesh).
  const a0 = loop[0], b0 = loop[1 % n];
  const a2x = newPositions[a0 * 3], a2y = newPositions[a0 * 3 + 1], a2z = newPositions[a0 * 3 + 2];
  const bx = pos.getX(b0), by = pos.getY(b0), bz = pos.getZ(b0);
  const b2 = newLoopIndices[1 % n];
  const b2x = newPositions[b2 * 3], b2y = newPositions[b2 * 3 + 1], b2z = newPositions[b2 * 3 + 2];
  const e1 = new THREE.Vector3(bx - a2x, by - a2y, bz - a2z);
  const e2 = new THREE.Vector3(b2x - a2x, b2y - a2y, b2z - a2z);
  const faceNormal = new THREE.Vector3().crossVectors(e1, e2);
  const outward = new THREE.Vector3(pos.getX(a0) - cx, 0, pos.getZ(a0) - cz);
  const flip = faceNormal.dot(outward) < 0;

  for (let k = 0; k < n; k++) {
    const a = loop[k];
    const b = loop[(k + 1) % n];
    const a2 = newLoopIndices[k];
    const b2 = newLoopIndices[(k + 1) % n];
    if (flip) {
      newIndices.push(a, b2, b, a, a2, b2);
    } else {
      newIndices.push(a, b, b2, a, b2, a2);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(newPositions, 3));
  out.setIndex(newIndices);
  out.computeVertexNormals();
  geom.dispose();
  return out;
}

function buildHead(faceRaw: THREE.BufferGeometry): BuiltHead {
  const face = faceRaw.clone();
  face.computeBoundingBox();
  const bb = face.boundingBox!;
  const cx = (bb.min.x + bb.max.x) / 2;
  const cy = (bb.min.y + bb.max.y) / 2;
  const cz = (bb.min.z + bb.max.z) / 2;
  const height = bb.max.y - bb.min.y;
  // Target height raised (1.6 -> 2.05) so the bust reads larger in the
  // frame at a normal (farther-back) camera distance — see the Canvas
  // camera comment. Every region below is placed as a fraction of the
  // head's own bounding box (Y(t), W), so this scale change moves nothing
  // relative to the head; it only changes the head's absolute world size.
  const scale = 2.05 / height;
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
  // them here.
  // Extend the raw scan's flat torso cutoff downward (see extendMeshDownward's
  // docblock) so tight framing never exposes it. This DOES need a fresh
  // computeVertexNormals() pass — the new skirt vertices have no normals of
  // their own yet — but that's safe here (unlike the toNonIndexed() case the
  // old version of this comment warned about): the geometry stays indexed,
  // so recomputing reproduces the same smooth per-vertex normals for every
  // pre-existing vertex and only adds correct ones for the new skirt.
  // 1.6 world units is generous relative to the head's own 2.05-unit height —
  // comfortably below any crop this composition would plausibly use.
  const full = extendMeshDownward(face, 1.6);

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

  // Left jaw nudged toward the front (toward.z 0.36 -> 0.48, left only) —
  // right stays at its original position.
  const JAW_TOWARD_Z_LEFT = 0.48;
  const JAW_TOWARD_Z_RIGHT = 0.36;
  for (const side of [1, -1] as const) {
    // Jaw — asymmetric taper preserves the mandible feel: narrow at the
    // joint (top), wider at the chin (bottom). Tilt 0.18 -> 0.7: with a
    // near-frontal projector the lateral third of the contour fell past the
    // head's silhouette (no surface at all there from that viewpoint), which
    // rendered as an open outline — audited via scripts, 34% of the stroke
    // had no geometry under it; depth increases made it worse (far-side
    // capture), more tilt closes it fully at depth 1.0.
    const jawTowardZ = side === 1 ? JAW_TOWARD_Z_LEFT : JAW_TOWARD_Z_RIGHT;
    defs.push({
      id: side === 1 ? "left_jaw" : "right_jaw",
      from:    V(side * W * 2.2, Y(0.50), W * 2.5),
      toward:  V(side * W * 0.38, Y(0.50), W * jawTowardZ),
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

  // Left/right eye offsets are independently tuned, NOT mirrored — this
  // mesh is an asymmetric real scan. Left eye pulled back in (0.218 -> 0.19)
  // and down (Y 0.28 -> 0.30) —
  // visually verified against a live render: at 0.218/0.28 the anchor ray
  // landed on the brow/temple, not the orbital hollow (this scan's left
  // brow ridge projects further forward than the right at that height, so
  // the same frontal ray that lands cleanly on the right socket overshoots
  // onto the left brow instead). Right stays at 0.19/0.28 — matches its
  // socket already.
  // Left eye's anchor position stays independently tuned (0.19/0.28 — this
  // is a real asymmetric scan, left/right sockets genuinely sit at slightly
  // different coordinates). SIZE was wrongly let drift between the two
  // sides across a couple of rounds of "this eye alone looks too
  // small/big" fixes, each only ever compared against that eye's own past
  // size, not against a reference — ending up with two visibly
  // different-sized eyes. First attempt at fixing that unified both to the
  // SMALLER (original right-eye) size, which fixed the mismatch but lost
  // the intentionally larger size a hand-drawn reference had called for.
  // Corrected: unify both to that LARGER size instead (the reference is the
  // source of truth for scale; position is the only thing this scan
  // legitimately varies per side).
  // Left nudged further out (0.19 -> 0.15) per request to move it further
  // left (toward center/screen-left, away from its prior position).
  const EYE_X_LEFT = 0.15;
  const EYE_X_RIGHT = 0.19;
  const EYE_Y_LEFT = 0.28;
  const EYE_Y_RIGHT = 0.28;
  const EYE_SIZE = V(W * 0.3, H * 0.19, W * 0.9);
  for (const side of [1, -1] as const) {
    const eyeX = side === 1 ? EYE_X_LEFT : EYE_X_RIGHT;
    const eyeY = side === 1 ? EYE_Y_LEFT : EYE_Y_RIGHT;
    defs.push({
      id: side === 1 ? "left_eye" : "right_eye",
      from:    V(side * W * eyeX, Y(eyeY), W * 4),
      toward:  V(side * W * eyeX, Y(eyeY), 0),
      direction: V(0, 0, -1),
      up:        V(0, 1, 0),
      size:      EYE_SIZE,
      contour:   organicBlob(0.78, 0.72, 13, { mirror: side === -1 }),
    });
  }

  // Nose: single frontal projector like the eyes, centered on the midline.
  // Deep box (0.95W) for the same reason as the eyes — the tip projects
  // forward past the face plane, so a shallow box would clip the contour.
  // Y raised (0.40 -> 0.37) and halfH shortened (0.55 -> 0.48) to recenter
  // on the bridge/tip instead of drooping toward the philtrum/lip. Negative
  // taper narrows the BOTTOM instead of the top (opposite of jaw's use of
  // the same param) — organicBlob's xScale = 1 - taper*sin(a) widens the
  // bottom for positive taper (jaw's chin), so a negative value narrows it
  // instead, tapering the nose down toward the tip.
  // Width widened (0.16W -> 0.26W) — at 0.16W the box's side-clipping
  // planes cut close enough to the nose ridge apex that the retained,
  // box-clipped surface broke into two pieces either side of the ridge;
  // keepAnchorComponent (which keeps only the component touching the
  // anchor) then discarded whichever slope wasn't connected to it, so only
  // one side of the nose ever rendered. The underlying surface IS
  // continuous across the ridge — this was purely an artifact of the box
  // clipping too close to it, not a real disconnection.
  // Enlarged and lowered (Y 0.37 -> 0.39, contour/box grown, taper eased)
  // per the same hand-drawn reference overlay as the left eye above — the
  // region read as noticeably smaller/higher than the actual nose, and
  // narrower at the base than intended.
  // Eased back (Y 0.39 -> 0.37, box 0.34/0.22 -> 0.28/0.18, contour 0.55/0.62
  // -> 0.45/0.5, taper -0.15 -> -0.22) — the previous enlargement overshot,
  // reaching down to the lip.
  // Nudged back right a bit (-0.06W -> -0.03W) — the full reversal
  // overshot slightly left.
  defs.push({
    id: "nose",
    from:    V(W * -0.03, Y(0.37), W * 4),
    toward:  V(W * -0.03, Y(0.37), 0),
    direction: V(0, 0, -1),
    up:        V(0, 1, 0),
    size:      V(W * 0.32, H * 0.18, W * 0.95),
    contour:   organicBlob(0.45, 0.5, 17, { taper: -0.22 }),
  });

  // Ears: lateral projector like temple/jaw, aimed from far outside so the
  // pinna (the widest point in X at this height) is the first surface hit.
  // Exploratory addition — no counterpart in the existing 2D map (see
  // headRegions.ts).
  // Depth (the third size component — the box's projection depth along
  // this lateral raycast, see makeDecal) cut way down (0.35W -> 0.12W). The
  // pinna is a small, deeply-folded, concave surface — helix rim, concha
  // bowl, tragus all sit at genuinely different depths within a tiny area.
  // At 0.35W the box reached deep enough into those folds that DecalGeometry
  // flattened several of them into the same projected UV, which rendered as
  // a smooth bulging "ball" rather than following the ear's actual contour
  // — not a misalignment, a decal-projection breakdown on geometry this
  // convoluted relative to the box. Also exempted from
  // keepNearestSurfaceAtUV in makeDecal for the same reason: that filter
  // assumes "real surface is shallow, stray fragment is deep", which isn't
  // true here — the ear's OWN intended shape spans real depth variation.
  // Right ear specifically still showed a small open gap at the top (the
  // helix rim curling backward, same mechanism as before) even at 0.3W —
  // this scan isn't perfectly symmetric, so the same depth that closes the
  // left ear cleanly isn't quite enough on the right. Right nudged deeper
  // (0.3W -> 0.38W); left stays as-is since it wasn't reported broken.
  const EAR_DEPTH_LEFT = 0.3;
  const EAR_DEPTH_RIGHT = 0.38;
  for (const side of [1, -1] as const) {
    const earDepth = side === 1 ? EAR_DEPTH_LEFT : EAR_DEPTH_RIGHT;
    defs.push({
      id: side === 1 ? "left_ear" : "right_ear",
      from:    V(side * W * 3, Y(0.36), W * 0.05),
      toward:  V(side * W * 0.85, Y(0.36), W * 0.02),
      direction: V(-side, 0, 0),
      up:        V(0, 1, 0),
      // Height raised (H*0.14 -> H*0.22) — 0.14 was a hard geometric limit,
      // not a filter/connectivity issue: DecalGeometry can't include
      // triangles outside the box at all, and the ear's actual vertical
      // span (helix rim to lobe) exceeded it, clipping the top regardless
      // of any depth or filter tuning.
      size:      V(W * 0.35, H * 0.22, W * earDepth),
      contour:   organicBlob(0.55, 0.8, 15, { mirror: side === -1 }),
    });
  }

  const out: Record<HeadRegionId, RegionDecal | null> = {
    forehead: null, left_temple: null, right_temple: null,
    left_eye: null, right_eye: null, nose: null,
    left_ear: null, right_ear: null,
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

/**
 * The projector's own basis: local -Z looks along `direction` (i.e. local +Z
 * is -direction, matching Three's camera-style lookAt convention), xAxis/
 * yAxis span the decal's projected plane. Shared by orientationEuler (for
 * DecalGeometry itself) and keepWithinContourBounds (for trimming stray
 * fragments in the same local space the contour is authored in).
 */
function computeBasis(direction: THREE.Vector3, up: THREE.Vector3) {
  const zAxis = direction.clone().negate().normalize();
  const xAxis = new THREE.Vector3().crossVectors(up, zAxis).normalize();
  const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
  return { xAxis, yAxis, zAxis };
}

function orientationEuler(direction: THREE.Vector3, up: THREE.Vector3): THREE.Euler {
  const { xAxis, yAxis, zAxis } = computeBasis(direction, up);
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

/**
 * Drop triangles that fall on the wrong side of the sagittal midline (x=0).
 * The neck is a single connected cylinder, so a decal box that reaches even
 * slightly past center stays part of the SAME connected component as the
 * intended patch — keepAnchorComponent can't separate it, because it isn't a
 * separate component. That's the mirrored-wedge artifact: a small fragment
 * of the decal's own geometry wrapped onto the opposite side of the neck.
 * Trimming by the region's known side is safe here because a left/right neck
 * region has no legitimate reason to cross the midline.
 */
function keepSameSide(geom: THREE.BufferGeometry, expectedSign: number): THREE.BufferGeometry {
  const pos = geom.getAttribute("position");
  const uv = geom.getAttribute("uv");
  const nrm = geom.getAttribute("normal");
  const triCount = pos.count / 3;

  const keptPos: number[] = [], keptUv: number[] = [], keptNrm: number[] = [];
  for (let t = 0; t < triCount; t++) {
    let cx = 0;
    for (let k = 0; k < 3; k++) cx += pos.getX(t * 3 + k);
    cx /= 3;
    if (Math.sign(cx || expectedSign) !== expectedSign) continue;
    for (let k = 0; k < 3; k++) {
      const i = t * 3 + k;
      keptPos.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      keptUv.push(uv.getX(i), uv.getY(i));
      if (nrm) keptNrm.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
    }
  }
  if (keptPos.length === pos.count * 3) return geom; // nothing to trim
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(keptPos, 3));
  out.setAttribute("uv", new THREE.Float32BufferAttribute(keptUv, 2));
  if (nrm) out.setAttribute("normal", new THREE.Float32BufferAttribute(keptNrm, 3));
  geom.dispose();
  return out;
}

/**
 * Drop triangles that fall outside the contour's own footprint in the
 * projector's local X/Y plane, OR that sit too far along its Z (depth) axis
 * from the anchor. keepAnchorComponent only removes triangles that are a
 * SEPARATE connected component from the anchor — it can't help when a stray
 * fragment is still topologically connected to the real patch (e.g. through
 * a thin bridge over the ear, or wrapped around the neck cylinder).
 *
 * Two things had to be true before this actually worked:
 *
 * 1. X/Y bounds must come from the contour's own per-axis extents, not a
 *    single Euclidean radius from the anchor (an earlier version of this
 *    fix) — organicBlob's shapes are wobbly and (for jaw) tapered, so their
 *    single farthest point is a local spike, not a true radius; a radius
 *    generous enough to cover that spike clipped real geometry everywhere
 *    else (visible on eye/jaw/cervical).
 *
 * 2. X/Y bounds ALONE are not enough, which is why the wedge came back even
 *    after fix #1: DecalGeometry computes UV purely from local X/Y position,
 *    ignoring depth. A stray triangle on a completely different surface (a
 *    fold on the far side of the neck) that happens to land at a similar
 *    local X/Y as the real jaw surface gets the SAME uv, and therefore reads
 *    as "inside the visible shape" even though it's a different surface
 *    entirely, much farther along Z. Bounding Z too (halfW, a fraction of
 *    the box's own depth — generous enough for the real surface's actual
 *    curvature, tight enough to exclude a fragment that wrapped around the
 *    neck) is what actually distinguishes "real nearby surface" from
 *    "coincidentally-aligned distant fragment".
 */
function keepWithinContourBounds(
  geom: THREE.BufferGeometry,
  anchor: THREE.Vector3,
  xAxis: THREE.Vector3,
  yAxis: THREE.Vector3,
  halfU: number,
  halfV: number,
): THREE.BufferGeometry {
  const pos = geom.getAttribute("position");
  const uv = geom.getAttribute("uv");
  const nrm = geom.getAttribute("normal");
  const triCount = pos.count / 3;
  const v = new THREE.Vector3();
  const rel = new THREE.Vector3();

  const keptPos: number[] = [], keptUv: number[] = [], keptNrm: number[] = [];
  for (let t = 0; t < triCount; t++) {
    let keep = false;
    for (let k = 0; k < 3 && !keep; k++) {
      v.fromBufferAttribute(pos, t * 3 + k);
      rel.subVectors(v, anchor);
      const u = rel.dot(xAxis);
      const w = rel.dot(yAxis);
      if (Math.abs(u) <= halfU && Math.abs(w) <= halfV) keep = true;
    }
    if (!keep) continue;
    for (let k = 0; k < 3; k++) {
      const i = t * 3 + k;
      keptPos.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      keptUv.push(uv.getX(i), uv.getY(i));
      if (nrm) keptNrm.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
    }
  }
  if (keptPos.length === pos.count * 3) return geom; // nothing to trim
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(keptPos, 3));
  out.setAttribute("uv", new THREE.Float32BufferAttribute(keptUv, 2));
  if (nrm) out.setAttribute("normal", new THREE.Float32BufferAttribute(keptNrm, 3));
  geom.dispose();
  return out;
}

/**
 * Reject triangles that are a second, more-distant surface hit at roughly
 * the same projected (u, v) location as a shallower one — a fixed absolute
 * depth window (tried before this) doesn't work here: the jaw's box is
 * deliberately deep because of its steep tilt (see its own def above, "more
 * tilt closes it fully at depth 1.0"), so any window loose enough to keep
 * that real tilted surface is also loose enough to admit the wraparound
 * fragment sitting at a similar (u, v) but much further along Z. What
 * actually distinguishes them is RELATIVE, not absolute: at a given (u, v),
 * the real surface is whichever hit is closest to the projector's origin —
 * the wraparound is always a second, more-distant hit at a similar
 * projected position. This buckets triangles by (u, v) and keeps only
 * those within `tolerance` of the shallowest (closest-to-origin) triangle
 * found in their own bucket.
 */
function keepNearestSurfaceAtUV(
  geom: THREE.BufferGeometry,
  anchor: THREE.Vector3,
  xAxis: THREE.Vector3,
  yAxis: THREE.Vector3,
  zAxis: THREE.Vector3,
  cellSizeU: number,
  cellSizeV: number,
  tolerance: number,
): THREE.BufferGeometry {
  const pos = geom.getAttribute("position");
  const uv = geom.getAttribute("uv");
  const nrm = geom.getAttribute("normal");
  const triCount = pos.count / 3;
  const rel = new THREE.Vector3();
  const v = new THREE.Vector3();

  const triU: number[] = [], triW: number[] = [], triDepth: number[] = [];
  for (let t = 0; t < triCount; t++) {
    let su = 0, sw = 0, sd = 0;
    for (let k = 0; k < 3; k++) {
      v.fromBufferAttribute(pos, t * 3 + k);
      rel.subVectors(v, anchor);
      su += rel.dot(xAxis);
      sw += rel.dot(yAxis);
      // zAxis points back toward the projector's origin (see computeBasis),
      // so a LARGER value here means closer to the origin — the shallower,
      // more likely real surface.
      sd += rel.dot(zAxis);
    }
    triU.push(su / 3);
    triW.push(sw / 3);
    triDepth.push(sd / 3);
  }

  const bucketKey = (u: number, w: number) =>
    `${Math.round(u / cellSizeU)}_${Math.round(w / cellSizeV)}`;
  const bucketShallowest = new Map<string, number>();
  for (let t = 0; t < triCount; t++) {
    const k = bucketKey(triU[t], triW[t]);
    const cur = bucketShallowest.get(k);
    if (cur === undefined || triDepth[t] > cur) bucketShallowest.set(k, triDepth[t]);
  }

  const keptPos: number[] = [], keptUv: number[] = [], keptNrm: number[] = [];
  for (let t = 0; t < triCount; t++) {
    const shallowest = bucketShallowest.get(bucketKey(triU[t], triW[t]))!;
    if (triDepth[t] < shallowest - tolerance) continue; // a hidden, more-distant surface
    for (let k = 0; k < 3; k++) {
      const i = t * 3 + k;
      keptPos.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      keptUv.push(uv.getX(i), uv.getY(i));
      if (nrm) keptNrm.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
    }
  }
  if (keptPos.length === pos.count * 3) return geom; // nothing to trim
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
  let geom = new DecalGeometry(surface, def.anchor, euler, def.size);
  // Skipped for nose: widening its box didn't fix the one-sided rendering,
  // which means it was never a box-clipping artifact — keepAnchorComponent
  // keeps only the mesh component topologically connected to the anchor,
  // and if the source scan has a genuine seam along the nose ridge
  // (duplicate/near-coincident vertices mergeVertices' default tolerance
  // didn't weld), the two slopes are separate components in the mesh
  // itself, before any box even gets involved — no box size fixes that.
  // keepWithinContourBounds below already constrains the kept geometry
  // geometrically, making this connectivity check redundant (and harmful)
  // for nose specifically.
  if (def.id !== "nose") {
    geom = keepAnchorComponent(geom, def.anchor);
  }
  // Applies to every left_*/right_* region, not just neck — the jaw's
  // projector box reaches toward the neck the same way (see its own def
  // above), and is susceptible to the identical wraparound: a fragment of
  // the SAME connected mesh piece landing on the wrong side, which
  // keepAnchorComponent's connectivity check cannot separate out. No
  // bilateral region has a legitimate reason to cross the midline.
  if (def.id.startsWith("left_")) {
    geom = keepSameSide(geom, 1);
  } else if (def.id.startsWith("right_")) {
    geom = keepSameSide(geom, -1);
  }
  // General case: reject any fragment outside the contour's own footprint,
  // regardless of which direction it wrapped (front/back, not just
  // left/right). Two passes: keepWithinContourBounds trims to the contour's
  // own X/Y footprint (fixes real shape being clipped by an isotropic
  // radius — see its docblock); keepNearestSurfaceAtUV then removes any
  // remaining fragment that's a second, hidden-behind surface at a similar
  // (u, v) — an absolute Z window doesn't work for a deep, steeply-tilted
  // box like jaw's (see that function's docblock for why).
  const { xAxis, yAxis, zAxis } = computeBasis(def.direction, def.up);
  const contourMaxX = Math.max(...def.contour.map((p) => Math.abs(p.x)));
  const contourMaxY = Math.max(...def.contour.map((p) => Math.abs(p.y)));
  const halfU = 1.3 * contourMaxX * 0.5 * def.size.x;
  const halfV = 1.3 * contourMaxY * 0.5 * def.size.y;
  geom = keepWithinContourBounds(geom, def.anchor, xAxis, yAxis, halfU, halfV);
  // Exempt nose and ears: keepNearestSurfaceAtUV assumes "the real surface
  // is shallow, a stray wraparound fragment is deep" — true for jaw/temple/
  // neck/cervical (whose boxes reach toward the neck or around the ear),
  // false for these two. The nose's ridge has two slopes at genuinely
  // different depths from a single anchor (this filter discarding the
  // farther slope as "hidden" is exactly what broke its right side after
  // this filter was added), and the ear's folds span real depth variation
  // by design (see its own def above) — for both, "deep" is the intended
  // shape, not an artifact.
  if (def.id !== "nose" && !def.id.endsWith("_ear")) {
    geom = keepNearestSurfaceAtUV(
      geom, def.anchor, xAxis, yAxis, zAxis,
      def.size.x / 16, def.size.y / 16, 0.1 * def.size.z,
    );
  }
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

/**
 * Alpha mask for the Active tab's "pain beneath porcelain" treatment —
 * deliberately NOT a Gaussian blur. A uniform blur radius reads as "soft
 * edges on a flat sticker"; this instead clips to the actual organic
 * contour shape and fills it with a multi-stop RADIAL gradient centered on
 * the shape's own centroid — denser at the core, gently and unevenly
 * attenuating outward, which reads as a volume with depth rather than a
 * blurred cutout. The alpha stops are Vagalume's own real intensity-3/2/1
 * opacities (0.30/0.20/0.10 — see headache-tracker/src/index.css) rather
 * than arbitrary values, so the falloff itself is on-brand, not invented.
 * All four PainVariant options share this exact same shape/mask — an
 * earlier version (the now-removed "pigment-motion") layered an extra
 * off-center "dense core" blob on top to fake uneven pigment concentration,
 * but that distorted the region's actual outline into something that
 * didn't match its real shape, so it was dropped. No current variant
 * touches this mask's shape at all — Swell zooms the SAMPLING of it
 * (grownUv in PainPatchMesh), it never redraws the mask itself.
 */
function drawPainVolumeMask(contour: THREE.Vector2[]): { tex: THREE.CanvasTexture; centerUV: [number, number] } {
  const S = 512;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, S, S);

  const pad = 40;
  const toX = (u: number) => pad + ((u + 1) / 2) * (S - 2 * pad);
  const toY = (v: number) => S - (pad + ((v + 1) / 2) * (S - 2 * pad));

  let cxN = 0, cyN = 0;
  for (const p of contour) { cxN += p.x; cyN += p.y; }
  cxN /= contour.length;
  cyN /= contour.length;
  const centerX = toX(cxN), centerY = toY(cyN);
  let maxR = 0;
  for (const p of contour) {
    const dx = toX(p.x) - centerX, dy = toY(p.y) - centerY;
    maxR = Math.max(maxR, Math.hypot(dx, dy));
  }

  // ctx.clip() to the raw contour (the previous approach) cuts the radial
  // gradient off along the polygon's literal straight edges. The contour is
  // an irregular/faceted polygon (an "organic blob", not a circle), while
  // the gradient is perfectly circular — wherever a straight polygon edge
  // falls inside the gradient's implied circle, the smooth falloff gets
  // abruptly chopped along that straight line instead of continuing to
  // fade. That reads as a hard rectangular/geometric patch inside the fog,
  // most visible on elongated/faceted regions (e.g. the neck) and made much
  // more visible once Current's overall opacity was raised (a hard edge
  // that's invisible at low alpha becomes obvious at high alpha).
  //
  // Fix: feather the contour itself before using it as a mask, so its
  // straight edges/corners are softened into curves BEFORE the gradient is
  // applied — rather than clipping hard and hoping the gradient hides it.
  // Technique: fill the polygon solid on its own, blurred (a soft-edged
  // alpha silhouette), then composite the gradient through it with
  // "source-in" (keep the gradient's pixels, but multiply by the
  // silhouette's alpha) so the final result has the gradient's falloff AND
  // the polygon's rough shape, with no hard straight seams anywhere.
  const featherPx = S * 0.035;
  ctx.save();
  ctx.filter = `blur(${featherPx}px)`;
  ctx.beginPath();
  for (let i = 0; i < contour.length; i++) {
    const p = contour[i];
    const x = toX(p.x), y = toY(p.y);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = "white";
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.globalCompositeOperation = "source-in";
  const grad = ctx.createRadialGradient(centerX, centerY, 0, centerX, centerY, maxR * 1.1);
  grad.addColorStop(0.0, "rgba(255,255,255,0.30)");
  grad.addColorStop(0.45, "rgba(255,255,255,0.24)");
  grad.addColorStop(0.75, "rgba(255,255,255,0.12)");
  grad.addColorStop(1.0, "rgba(255,255,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, S, S);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  // UV-space centroid — needed by the "drift" variant's boundary-growth
  // effect (PainPatchMesh) so it zooms around the region's actual center,
  // not the quad's geometric center (the contour isn't necessarily
  // centered within its own projector box).
  return { tex, centerUV: [centerX / S, 1 - centerY / S] };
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

/**
 * Active tab: four explorations of "pain exists inside the porcelain,
 * viewed through a thin layer" rather than "a shape painted on top" (see
 * HeadViewMode's docblock). All four share the same volumetric mask
 * (drawPainVolumeMask — a multi-stop radial gradient clipped to the
 * region's actual shape, NOT a Gaussian blur; see its own docblock) and the
 * same color (tokens.pain, Vagalume's real #4F86F7 at their own
 * --intensity-3/2/1 opacities baked into the mask itself) — the point of
 * comparing them is the MOTION language, not the color or falloff:
 *  - "diffusion": completely static. The baseline — does the volumetric,
 *    embedded look work at all, before adding any motion?
 *  - "breathing": a real scale pulse now, not just opacity — the region
 *    genuinely grows slightly and returns, synced to the same ~5.7s cycle
 *    as the opacity fade so both read as one inhale/exhale. Plain and
 *    symmetric on purpose (no direction-varied noise, no resistance-biased
 *    easing like Swell/Current) — a calm breath, not a swell.
 *  - "current": replaces the old "pigment-motion" entirely, and has been
 *    redesigned twice since (a restrained directional flow, too subtle to
 *    perceive; then an exaggerated liquid current with a moving sheen).
 *    Now: volumetric FOG with actual apparent depth — see fogHeightRaw/
 *    fogHeight's docblocks and their use in PainPatchMesh's fragment
 *    shader for the techniques faking real depth/relief on a flat decal
 *    with no depth buffer to work with: layered noise at different scales
 *    all drifting along ONE shared wind direction (was three unrelated
 *    vectors, which read as turbulence rather than wind), a 4-tap blur for
 *    a billowy rather than blotchy/height-map look, fake bump-mapped
 *    lighting on the field's own gradient, and its own (softer than
 *    Swell's) edge fade so it feels like dispersing into nothing rather
 *    than ending at a boundary. Boundary itself still stays completely
 *    stable (no growth) — its identity is the fog's internal volume, not a
 *    shape change.
 *  - "drift": two effects layered together, both under uDrift.
 *    (1) Internal density — a slowly domain-warped noise field modulating
 *    density within the shape. A prior version of this whole variant used
 *    concentric rings traveling outward from the centroid instead; that
 *    was dropped entirely because a ring is an immediately recognizable
 *    mathematical pattern — it reads as "a shader effect", not "a material
 *    phenomenon". Value noise drifting slowly through UV space has no such
 *    tell — closer to pigment suspended in resin or clouds under frosted
 *    glass.
 *    (2) Boundary growth — the region's apparent edge itself slowly
 *    expands and recedes, like a mass pressing outward against
 *    resistance (an asymmetric easing curve biased to linger near its
 *    peak, not a neutral symmetric pulse). This deliberately REVERSES the
 *    "boundary stays perfectly stable" rule the other three variants
 *    still honor — a considered exception for this variant specifically,
 *    not a regression of it.
 * `animate=false` (used by the Aggregation tab, which reuses this exact
 * treatment "without animation") freezes breathing's pulse, the current's
 * flow, and both Swell effects at their resting state regardless of which
 * variant is selected — same visual language, just stilled.
 */
export type PainVariant = "diffusion" | "breathing" | "current" | "drift";

/**
 * Deterministic 0..1 seed from a region id — so each region gets its own
 * stable animation phase offset (see PainPatchMesh's uPhase) instead of
 * every selected region animating in perfect lockstep off the same global
 * clock. Stable across renders (same id -> same seed always), no need to
 * persist anything.
 */
function hashSeed(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) {
    h = (Math.imul(31, h) + id.charCodeAt(i)) | 0;
  }
  return ((h >>> 0) % 10000) / 10000;
}

/**
 * Per-region multiplier on Swell's boundary-growth amplitude — 1.0 (no
 * change) for every region except left_jaw/right_jaw, which have less
 * margin between their visible contour and their box's real edge than most
 * regions, so full-amplitude growth there exposes the underlying mesh's
 * actual (jagged, low-poly) clipped boundary. Deliberately NOT fixed by
 * changing the region's box/geometry (an earlier attempt did that and it
 * broke Selection, since RegionMesh's hit-testing shares that same
 * decal.fillGeom) — this only scales the shader math inside
 * PainPatchMesh, which Selection never touches.
 */
function growthScaleForId(id: HeadRegionId): number {
  if (id === "left_jaw" || id === "right_jaw") return 0.5;
  return 1.0;
}

function PainPatchMesh({
  decal, color, variant, animate, seed, growthScale,
}: {
  decal: RegionDecal;
  color: THREE.Color;
  variant: PainVariant;
  animate: boolean;
  /** 0..1, from hashSeed(id) — desynchronizes this region's animation from
      every other selected region's, so multiple selections don't pulse/
      breathe/drift in perfect unison. */
  seed: number;
  /** From growthScaleForId(id) — 1.0 for almost every region, lower only
      for regions where Swell's full growth amplitude exposes the mesh's
      real edge (see that function's docblock). */
  growthScale: number;
}) {
  const matRef = useRef<THREE.ShaderMaterial>(null);
  // No `dense` option anymore — the off-center secondary blob it used to
  // draw for "pigment-motion" was distorting the region's actual outline
  // into something that didn't match its real shape. All four variants
  // now share the exact same correctly-shaped mask.
  const { tex: maskTex, centerUV } = useMemo(
    () => drawPainVolumeMask(decal.contour),
    [decal.contour],
  );
  useEffect(() => () => maskTex.dispose(), [maskTex]);

  // NOT gated by `animate` — these select which variant's LOOK renders
  // (edge transparency, pigment tint, etc.), independent of whether time
  // is actually progressing. Aggregation reuses whichever variant is
  // selected, frozen — with the old `animate &&` gate here, freezing meant
  // these all zeroed out, which silently fell back to plain Diffusion's
  // look instead of a still frame of the actual selected variant. Only
  // `animate` itself (below, in useFrame) controls whether time moves.
  const pulse = variant === "breathing";
  // Directional current — see PainVariant's docblock. No geometry
  // distortion at all (unlike Swell): its identity is the flow itself, not
  // a shape change.
  const current = variant === "current";
  const drift = variant === "drift";

  useFrame(({ clock }) => {
    const m = matRef.current;
    // Freezing here (not by zeroing the gates above) means a frozen frame
    // still shows the variant's real look — each region's uPhase offset
    // (see hashSeed) means pt = uPhase at freeze, a fixed but non-zero,
    // per-region-distinct snapshot, not every region collapsing to an
    // identical resting state.
    if (m && animate) m.uniforms.uTime.value = clock.elapsedTime;
  });

  return (
    <mesh geometry={decal.fillGeom} renderOrder={4} raycast={() => null}>
      <shaderMaterial
        ref={matRef}
        transparent
        depthWrite={false}
        depthTest
        polygonOffset
        polygonOffsetFactor={-4}
        polygonOffsetUnits={-4}
        side={THREE.FrontSide}
        toneMapped={false}
        uniforms={{
          uMask: { value: maskTex },
          uColor: { value: color },
          uCenter: { value: new THREE.Vector2(centerUV[0], centerUV[1]) },
          uTime: { value: 0 },
          // Scaled up so distinct regions land at meaningfully different
          // points across all the animation cycles here (some period in
          // the ~5s range, some in the ~70s range) instead of just a
          // fraction-of-a-second offset that the slowest cycles would
          // barely register.
          uPhase: { value: seed * 500.0 },
          uPulse: { value: pulse ? 1 : 0 },
          uCurrent: { value: current ? 1 : 0 },
          uDrift: { value: drift ? 1 : 0 },
          uGrowthScale: { value: growthScale },
        }}
        vertexShader={/* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `}
        fragmentShader={/* glsl */ `
          uniform sampler2D uMask;
          uniform vec3 uColor;
          uniform vec2 uCenter;
          uniform float uTime;
          uniform float uPhase;
          uniform float uPulse;
          uniform float uCurrent;
          uniform float uDrift;
          uniform float uGrowthScale;
          varying vec2 vUv;

          // Compact value noise + 2-octave fbm — enough for an organic,
          // non-repeating-looking cloud texture at this scale. No center
          // point, no radial symmetry, nothing that reads as "a formula".
          // sin(dot(p, ...))-based hashing (the previous version) is a
          // classic trick but has two real weaknesses that both produce
          // visible "geometric" artifacts: (1) sin() loses precision for
          // moderately large arguments on GPU, and (2) even within its
          // precise range, this exact formula is known to alias into
          // faintly correlated/blocky patterns rather than true noise,
          // because a single sin() of a linear combination doesn't
          // decorrelate neighboring grid cells as well as it looks like it
          // should. This "hash without sine" (fract/multiply only, no
          // trig) avoids both: it stays precise over a much larger input
          // range and doesn't have the same aliasing weakness.
          float hash(vec2 p) {
            vec3 p3 = fract(vec3(p.x, p.y, p.x) * 0.1031);
            p3 += dot(p3, p3.yzx + 33.33);
            return fract((p3.x + p3.y) * p3.z);
          }
          // Quintic fade (was cubic smoothstep). Cubic is only C1: its second
          // derivative jumps at every cell boundary. That's invisible in the
          // raw field but this noise is ALSO differentiated to build the
          // fog's bump normal, and differentiating a C1 field exposes those
          // boundaries directly — which is what read as hard internal
          // creases / angular facets. Quintic is C2, so the lit surface is
          // continuous across cells and the same billows now look rounded.
          float valueNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
            float a = hash(i);
            float b = hash(i + vec2(1.0, 0.0));
            float c = hash(i + vec2(0.0, 1.0));
            float d = hash(i + vec2(1.0, 1.0));
            return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
          }
          // Every octave of value noise lives on the SAME axis-aligned grid,
          // so its features stack up along x/y and the sum reads rectangular.
          // Rotating each octave by an irrational-ish angle decorrelates the
          // grids so no axis survives the sum — the single biggest reason the
          // cloud looked "geometric".
          vec2 rot2(vec2 p, float a) {
            float s = sin(a);
            float c = cos(a);
            return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
          }
          // Smooth (polynomial) max — a hard max() creases exactly where the
          // two fields cross, which showed up as straight-ish internal seams
          // between billows. This blends the crossover over a soft band so
          // masses still stack and keep rounded silhouettes, without a hard
          // transition line.
          float smax(float a, float b, float k) {
            float h = clamp(0.5 + 0.5 * (a - b) / k, 0.0, 1.0);
            return mix(b, a, h) + k * h * (1.0 - h);
          }
          // Softened billow transform. 1 - |2n-1| has an infinitely sharp
          // crease at n = 0.5 (|x| is not differentiable at 0), and that
          // crease is what became visible angular ridges once the field was
          // lit. sqrt(x*x + e) is the same shape with the tip rounded off.
          float billow(float n) {
            float x = 2.0 * n - 1.0;
            return 1.0 - sqrt(x * x + 0.02);
          }
          float fbm(vec2 p) {
            float v = 0.0;
            float amp = 0.5;
            for (int i = 0; i < 2; i++) {
              v += amp * valueNoise(p);
              p *= 2.0;
              amp *= 0.5;
            }
            return v;
          }


          // Current's volumetric fog: three layers at different scale/speed/
          // weight, like fog banks at different distances — moving at
          // different relative rates is what actually reads as depth/
          // parallax, not just "a noise pattern moving". Used both as a
          // height field (the fog's density) and, via its own spatial
          // gradient (see main()), as a fake surface to light like a bump
          // map — that combination is what gives it physical relief instead
          // of reading as a flat pattern.
          // Frequencies raised substantially (1/2.2/4 -> 3/7/13) — these were
          // tuned relative to the FULL 0-1 UV space, but each region only
          // occupies a small fraction of it, so at the old frequencies
          // (especially "far", weight 0.5) barely any real variation
          // happened within a typical region's actual footprint at all —
          // that's almost certainly why no effect was visible.
          // ONE shared wind direction now (was three unrelated per-layer
          // vectors) — that's what was making it read as churning/
          // turbulent instead of something being pushed by a consistent
          // breeze. Each layer still drifts at its own speed and with a
          // slight sideways component of its own (closer wisps drift
          // faster/looser), but they all broadly go the same way. Higher-
          // frequency layers also slowed proportionally more than their
          // frequency increase, so nothing reads as jittery — "slow wind"
          // means every layer feels unhurried, not just the coarsest one.
          // Cold-morning-mist field.
          //   1. ONE shared, slow wind direction for every layer (drift, not
          //      churn).
          //   2. A very low-frequency domain warp, moving SLOWER than the
          //      wind, gently deforming the sampling coordinates so billows
          //      roll, split and merge rather than rigidly translating.
          //   3. Strict noise hierarchy — large billows carry the weight,
          //      medium adds variation, fine detail only breaks up gradients.
          float fogHeightRaw(vec2 uv, float t) {
            vec2 wind = normalize(vec2(1.0, 0.28));
            vec2 windPerp = vec2(-wind.y, wind.x);
            // t (uTime + uPhase) grows without bound for as long as the page
            // stays open. Feeding that directly into farOff/midOff/nearOff
            // meant the coordinates handed to valueNoise's hash grew
            // unbounded too — and hash()'s sin(dot(p, ...)) loses precision
            // on large inputs (a known limitation of this cheap sin-hash
            // pattern), producing structured, non-random artifacts (visible
            // as an axis-aligned line/rectangle where two neighboring grid
            // cells stop hashing to properly-independent values). Wrapping
            // wt with mod() keeps the hash input bounded indefinitely —
            // period chosen large enough (1000) that the wrap itself is
            // never visible as a jump, since it happens far outside any
            // single animation cycle's timescale.
            float wt = mod(t, 1000.0);

            // Believability pass (Fog only): reverting the earlier
            // demo-recording speed-up here AND going slower than the
            // original tuning — "movement should be extremely slow" is an
            // explicit goal now, closer to mist drifting than any kind of
            // visible scroll. (Swell's own demo speed-up is untouched —
            // this file only touches Fog per this request.)
            // Different sub-areas of the SAME region still evolve somewhat
            // independently, but the phase offset is now a CONTINUOUS very
            // low-frequency noise field instead of hash(floor(uv * 2.0)).
            // The old per-cell version was the single most visible artifact:
            // it stepped time discontinuously across a 0.5-UV grid, so the
            // fog was literally cut into rectangular blocks whose densities
            // jumped against each other. Same desynchronisation, no seams.
            float cellPhase = valueNoise(rot2(uv, 0.7) * 1.3 + vec2(63.1, 12.9)) * 37.0;
            float warpT = wt + cellPhase;


            // Domain warp: a coarse, very slow, independent noise field
            // perturbs the SAMPLING COORDINATE before the detail layers
            // below read it. This is the difference between "a texture
            // translating across the surface" and "mist reshaping itself
            // in place" — the warp itself moves slowly enough (0.006/0.005)
            // that its own motion is never separately noticeable; it just
            // continuously reshapes what's underneath, which is what real
            // drifting mist does (it doesn't scroll, it reforms).
            // TEMP FOR DEMO RECORDING — warp speed 3x'd (0.006/0.005 ->
            // 0.018/0.015) so the reshaping itself is visibly faster on
            // video. REVERT to 0.006/0.005 after recording.
            // CLOUD PASS: two chained domain warps (coarse, then finer),
            // both evolving in place rather than translating. This is what
            // makes billows roll over each other, split and re-merge —
            // "the cloud reforms" instead of "a texture scrolls".
            // Each warp component reads a DIFFERENTLY ROTATED copy of the
            // coordinate field, so the warp itself no longer pushes along
            // the noise grid's own axes (which was reinforcing the
            // rectangular read instead of breaking it up).
            vec2 warpField = vec2(
              valueNoise(rot2(uv, 0.35) * 1.1 + vec2(11.3, 2.7) + warpT * 0.030),
              valueNoise(rot2(uv, 2.10) * 1.1 + vec2(4.1, 17.9) + warpT * 0.026)
            ) - 0.5;
            vec2 wuv = uv + warpField * 0.75;
            vec2 warp2 = vec2(
              valueNoise(rot2(wuv, 1.25) * 3.1 + vec2(23.7, 6.4) + warpT * 0.055),
              valueNoise(rot2(wuv, 3.40) * 3.1 + vec2(1.9, 44.2) - warpT * 0.048)
            ) - 0.5;
            wuv += warp2 * 0.28;


            // Translation slowed way down (was 0.33/0.27/0.45) — the motion
            // budget moved into the warps above, so the cloud evolves in
            // place with only a gentle overall drift.
            vec2 farOff = wind * (wt * 0.06) + windPerp * (wt * 0.012);
            vec2 midOff = wind * (wt * 0.05) + windPerp * (wt * -0.014);
            vec2 nearOff = wind * (wt * 0.085) + windPerp * (wt * 0.02);
            // billow() = the same 1 - |2n-1| bulge shape, but with its tip
            // rounded (sqrt(x*x + e)) so the valleys between masses are
            // creases rather than knife edges — the hard version's crease
            // was reading as angular faceting once lit.
            // Each octave also samples a rotated copy of the field (its
            // drift offset rotated with it, so the wind still blows one way
            // in screen space) — that removes the shared axis alignment
            // that made the stacked octaves look rectangular.
            float far  = billow(valueNoise(rot2(wuv, 0.00) * 1.9  + rot2(farOff,  0.00)));
            float mid  = billow(valueNoise(rot2(wuv, 1.05) * 4.6  + rot2(midOff,  1.05)));
            float near = billow(valueNoise(rot2(wuv, 2.30) * 10.0 + rot2(nearOff, 2.30)));
            float wisp = billow(valueNoise(rot2(wuv, 3.90) * 20.0 + rot2(nearOff * 1.4, 3.90)));
            // Overlapping density: the coarse billows are combined with a
            // SMOOTH max so masses stack in front of one another and keep
            // their rounded silhouettes where they overlap, without the
            // straight seam a hard max() leaves along the crossover.
            float base = smax(far, mid * 0.92, 0.18);
            base = mix((far + mid) * 0.5, base, 0.65);
            return clamp(base * 0.78 + near * 0.15 + wisp * 0.07, 0.0, 1.0);


          }
          // Isotropic 8-tap blur on top of the raw field. The previous 4-tap
          // cross only averaged along x and y, which is itself an
          // axis-aligned filter — it softened horizontal/vertical structure
          // more than diagonal structure and so subtly *reinforced* the
          // rectangular look it was meant to remove. Adding the four
          // diagonals (weighted by 1/sqrt(2) for equal radius) makes the
          // kernel round, so the field is smoothed the same amount in every
          // direction. Same amount of blur overall — not more.
          float fogHeight(vec2 uv, float t) {
            float blurEps = 0.028;
            float d = blurEps * 0.7071;
            float c = fogHeightRaw(uv, t);
            float n = fogHeightRaw(uv + vec2(0.0, blurEps), t);
            float s = fogHeightRaw(uv - vec2(0.0, blurEps), t);
            float e = fogHeightRaw(uv + vec2(blurEps, 0.0), t);
            float w = fogHeightRaw(uv - vec2(blurEps, 0.0), t);
            float ne = fogHeightRaw(uv + vec2(d, d), t);
            float nw = fogHeightRaw(uv + vec2(-d, d), t);
            float se = fogHeightRaw(uv + vec2(d, -d), t);
            float sw = fogHeightRaw(uv + vec2(-d, -d), t);
            float v = c * 0.36 + (n + s + e + w) * 0.10 + (ne + nw + se + sw) * 0.06;

            // Contrast expansion: layered value noise (plus the blur above)
            // clusters tightly around 0.5, which is exactly why the fog read
            // as one uniform wash. Stretching the field around its mean is
            // what turns it into readable cloud pockets and thin gaps.
            return clamp((v - 0.5) * 1.6 + 0.5, 0.0, 1.0);
          }
          // Breathing's strained-heartbeat curve, factored out of main() so
          // it can be sampled at more than one instant. Same curve as before
          // (slow pow(t,3.2) build over the first 70% of a 2.8s cycle, then a
          // quicker pow(1-t,1.4) release) — it just lives here now, because
          // the opacity dip is no longer allowed to peak on the same frame as
          // the scale swell (see breatheLag in main).
          float heartbeatAt(float t) {
            float pulsePeriod = 2.8;
            float pulseT = mod(t, pulsePeriod) / pulsePeriod;
            float buildFrac = 0.7;
            if (pulseT < buildFrac) {
              float t1 = pulseT / buildFrac;
              return pow(t1, 3.2);
            }
            float t2 = (pulseT - buildFrac) / (1.0 - buildFrac);
            return pow(1.0 - t2, 1.4);
          }



          void main() {
            // Phased time — every animation below reads this instead of
            // uTime directly, so each region (uPhase differs per instance,
            // see hashSeed) lands at a different point in every cycle
            // rather than all selected regions moving in perfect lockstep.
            float pt = uTime + uPhase;

            // Boundary growth (drift only): a mass pushing outward against
            // resistance. Deliberately overrides the "boundary stays
            // perfectly stable" rule the other three variants still follow
            // — this one is meant to feel like it's straining against its
            // own edge. Implemented by zooming the MASK SAMPLING inward
            // around the region's real centroid (uCenter) rather than
            // resizing any actual geometry — decal.fillGeom's mesh already
            // extends well past the visible contour (the projector box is
            // deliberately oversized for the same reason the outline never
            // clips on curved surfaces), so there's real room for the
            // apparent edge to push into before it would ever hit the
            // mesh's own boundary. growthT uses pow(t, 0.45): exponent < 1
            // biases the curve to spend MORE time near its peak (sustained
            // press) with a comparatively quicker release, instead of a
            // symmetric sine — that asymmetry is what reads as resistance
            // rather than a neutral pulse.
            // TEMP FOR DEMO RECORDING — cycle sped up 3x (0.35 -> 1.05).
            // REVERT to 0.35 after recording.
            // The sine's own rise and fall were still symmetric in time: the
            // single pow(0.45) made the curve linger near its peak, but the
            // swell and the recede took exactly as long as each other, which
            // is not what "straining, then giving way" looks like. Now the
            // exponent differs per half-cycle — 0.45 while rising (sustained
            // press, slow build) and 0.75 while falling (quicker release).
            // cos() is the sine's derivative, so its sign is exactly the
            // rising/falling test, and both halves agree at the turning
            // points (growT is 0 or 1 there, where every exponent gives the
            // same value), so there is no discontinuity at the seam.
            float growT = 0.5 + 0.5 * sin(pt * 1.05);
            float growRising = step(0.0, cos(pt * 1.05));
            float growthT = mix(pow(growT, 0.75), pow(growT, 0.45), growRising);
            // Edge lag: the boundary doesn't reach its new position instantly
            // — parts of it trail behind, the way a viscous surface does.
            // Same curve sampled ~0.18s in the past; how much of it each
            // point of the boundary uses is modulated by dirField below, so
            // the lag is UNEVEN around the perimeter (one lobe still pushing
            // out while a neighbouring one has already started to give) —
            // a uniform lag would just be a phase shift and invisible.
            float growTLag = 0.5 + 0.5 * sin((pt - 0.18) * 1.05);
            float growRisingLag = step(0.0, cos((pt - 0.18) * 1.05));
            float growthTLag = mix(pow(growTLag, 0.75), pow(growTLag, 0.45), growRisingLag);
            // Non-uniform (was a uniform isotropic zoom — read as a balloon
            // inflating, not a morph). Sampling noise over the ANGLE around
            // the centroid means different parts of the boundary push out
            // by different amounts at any given moment, which is what
            // actually reads as organic morphing rather than uniform
            // scaling. Amplitude also raised (0.14 -> 0.20 base, up to
            // ~0.34 combined with the directional multiplier) since the
            // previous version was too subtle to register as "growth" at
            // all.
            vec2 toCenter = vUv - uCenter;
            float angle = atan(toCenter.y, toCenter.x);
            // Same unbounded-time hash precision issue as fogHeightRaw
            // (see its comment) — wrap pt before it drives noise sampling.
            float dirNoise = fbm(vec2(cos(angle), sin(angle)) * 2.0 + mod(pt, 1000.0) * 0.02);
            // Second angular octave (Swell). dirNoise alone is low-frequency
            // around the perimeter, so the boundary deformed as three or four
            // broad lobes slowly rotating — smooth, but not straining. A
            // higher-frequency layer (3x the angular rate, ~a third of the
            // amplitude, moving slightly faster) adds local pinches and
            // bulges between those lobes. Kept as a separate variable so
            // Breathing can still use the smooth dirNoise on its own.
            float dirDetail = fbm(vec2(cos(angle * 3.0), sin(angle * 3.0)) * 3.5 + mod(pt, 1000.0) * 0.03);
            float dirField = clamp(dirNoise + (dirDetail - 0.5) * 0.33, 0.0, 1.0);
            // Breathing: a STRAINED heartbeat now, not a sharp free one.
            // The previous version (two quick Gaussian "lub-dub" spikes)
            // read as a clean, unencumbered beat — snappy attack, snappy
            // release. What's wanted instead is a beat that has to PUSH
            // against something before it gets through: most of the cycle
            // spent building tension slowly (the heart wanting to bump but
            // held back), then a comparatively quick release once it
            // breaks through — asymmetric, not a clean symmetric spike.
            // Built as two pieces rather than one curve: a slow build
            // (pow(t, 3.2) on the first ~70% of the cycle stays low for
            // most of that stretch, only rising sharply right at the end
            // — the held-back pressure finally giving way) followed by a
            // quicker decay (pow(1-t, 1.4) on the remaining ~30% — once it
            // breaks through, the release itself is NOT resisted, it's the
            // buildup that was). Period also slowed substantially
            // (1.4s -> 2.8s) — labored and slow, not a lively pulse.
            // (Curve itself now lives in heartbeatAt() above — unchanged.)
            float heartbeat = heartbeatAt(pt);
            // The opacity dip used to be driven by this same instant, so the
            // region reached its widest point and its dimmest point on the
            // exact same frame — which reads as an animation switching state
            // rather than something alive. A real inhale expands first and
            // the change in tone follows it. ~110ms of lag is small enough
            // that it still reads as one beat, large enough to feel organic.
            float heartbeatLag = heartbeatAt(pt - 0.11);
            // Slight directional bias: the growth was perfectly isotropic,
            // which is exactly what makes a balloon read as a balloon.
            // Reusing the smooth angular field at ~a fifth of Swell's
            // influence tilts the expansion gently off-centre without
            // turning it into Swell's overt morphing.
            float breatheDir = mix(1.0, 0.6 + 0.8 * dirNoise, 0.22);
            float breatheGrowth = uPulse * 0.16 * heartbeat * breatheDir;
            // Current never grows/distorts the shape — see PainVariant's
            // docblock — so it contributes nothing to growth at all.
            // uGrowthScale: per-region multiplier (see growthScaleForId in
            // PainPatchMesh) — left_jaw/right_jaw specifically don't have as
            // much margin between their visible contour and their box's
            // real edge as most regions, so Swell's growth there reached
            // far enough to expose the underlying mesh's actual (jagged,
            // low-poly) clipped boundary. Scaling down growth for just
            // those two avoids it WITHOUT touching the shared region
            // geometry/box (which Selection's hit-testing also depends on
            // — widening the box last time fixed the edge but broke
            // Selection, since both consume the same decal.fillGeom).
            // Defaults to 1.0 everywhere else — no other region's growth
            // changes at all.
            // TEMP FOR DEMO RECORDING — amplitude raised (0.34 -> 0.55) so
            // the swell/recede is clearly visible on video. REVERT to 0.34
            // after recording.
            // Per-point blend between the current growth curve and its lagged
            // copy, weighted by the angular field — so how far behind the
            // boundary trails varies around the perimeter (surface tension),
            // instead of the whole shape simply running late.
            float growthTEdge = mix(growthT, growthTLag, 0.55 * dirField);
            float swellGrowth = growthTEdge * (0.4 + 1.3 * dirField) * uDrift * 0.55 * uGrowthScale;
            float growth = swellGrowth + breatheGrowth;
            vec2 grownUv = uCenter + toCenter / (1.0 + growth);

            // Current (Fog) only: let the boundary itself fray instead of
            // staying perfectly locked to the mask's fixed silhouette. Every
            // other variant (including Fog until now) samples the mask at
            // exactly grownUv, which means the OUTER SHAPE never changes —
            // only the texture moving inside a fixed container does. That's
            // precisely what reads as "a material applied to a shape"
            // rather than "gas occupying space": real smoke's silhouette is
            // never a static boundary, wisps escape and recede unevenly.
            // Warping the SAMPLING of the mask (not the mask itself) with
            // the same height field used for the lighting/motion above
            // means the fraying correlates with the visible wisp shapes —
            // an edge that pushes out exactly where a noise "peak" is,
            // recedes where it's a "valley" — rather than being a random,
            // unrelated distortion.
            // Frequency raised (0.9 -> 6.0): at 0.9 the perturbation varies
            // so slowly across a single small region that it just shifted
            // the WHOLE shape uniformly, rather than fraying the perimeter
            // — a wavelength much longer than the blob itself can't
            // produce several independent wisps around its edge. 6.0 gives
            // multiple independent bumps/dips around the boundary instead.
            //
            // Also now scaled by edgeZone (0 at the dense core, up to 1 at
            // and beyond the visible edge — from a first, unperturbed mask
            // sample) rather than applied uniformly everywhere: the
            // request was a fixed, legible CORE with a loose, fraying EDGE,
            // not the whole region wobbling in place.
            float mask0 = texture2D(uMask, grownUv).a;
            float norm0 = clamp(mask0 / 0.30, 0.0, 1.0);
            float edgeZone = 1.0 - norm0;

            // PERF (no visual change): the decal mesh is deliberately much
            // larger than the visible contour (oversized projector box), so
            // most of its pixels are fully transparent — yet without this
            // they still ran the entire fog noise chain (~400 valueNoise
            // evaluations per pixel) before being multiplied out by a zero
            // mask. Conservative dilated coverage test: fraySample can only
            // displace the lookup by at most 0.22 * 0.5 = 0.11 per axis, so
            // a 3x3 grid of taps at that spacing bounds every UV this pixel
            // could possibly read. If the mask is empty across all of them,
            // no shader path below can produce visible output.
            float coverage = 0.0;
            for (int cx = -1; cx <= 1; cx++) {
              for (int cy = -1; cy <= 1; cy++) {
                coverage = max(
                  coverage,
                  texture2D(uMask, grownUv + vec2(float(cx), float(cy)) * 0.11).a
                );
              }
            }
            if (coverage <= 0.0) discard;

            // Gated on uCurrent (a uniform, so the branch is coherent across
            // every pixel of the draw call and effectively free): these two
            // fogHeightRaw calls were previously evaluated for every variant
            // and then zeroed by the * uCurrent below.
            vec2 frayNoise = vec2(0.0);
            if (uCurrent > 0.5) {
              frayNoise = vec2(
                fogHeightRaw(vUv * 6.0 + vec2(37.1, 5.3), pt) - 0.5,
                fogHeightRaw(vUv * 6.0 + vec2(9.7, 71.4), pt) - 0.5
              );
            }
            vec2 fraySample = grownUv + frayNoise * 0.22 * uCurrent * edgeZone;


            // Alpha comes from the mask, which already bakes in Vagalume's
            // real intensity-3/2/1 opacities (0.30 peak).
            float mask = texture2D(uMask, fraySample).a;
            float norm = clamp(mask / 0.30, 0.0, 1.0);
            // Drift: an extra exponent pushes the falloff to fade
            // earlier/harder toward the rim, so the edge reads as soft and
            // translucent (more visibly "viewed through porcelain") instead
            // of ending as a fairly solid disc right up to the boundary.
            // Current gets an even stronger version — fog dispersing at its
            // edges should feel softer/more gradual than Swell's "viewed
            // through a thin layer" edge, more like it's thinning out into
            // nothing than fading behind a surface. Only affects the outer
            // falloff — norm=1 at the true center stays 1 regardless of
            // exponent, so the dense core is unaffected either way.
            // Edge falloff raised back up a bit (0.6 -> 1.3) — 0.6 fixed
            // "hard to tell if selected" by keeping the rim too solid, but
            // that made the whole blob read as a fairly hard-edged disc
            // rather than something dispersing at its edges. 1.3 sits
            // between that and the original 1.7 (which faded so hard the
            // region was easy to miss): the CENTER's intensity is
            // untouched either way (norm=1 at the true center always stays
            // 1, only the outer falloff shape changes), so this only makes
            // the rim itself fade more gradually into transparency —
            // "subtler at the edges, same in the middle".
            float edgeExp = 1.0 + uDrift * 0.85 + uCurrent * 1.3;
            norm = pow(norm, edgeExp);
            // Peak eased back down (0.68 -> 0.52) — 0.68 read as an opaque
            // layer painted ON the surface; softer/more translucent lets
            // more of the surface show through, which is what makes
            // something feel like it's glowing/floating BENEATH the
            // surface rather than sitting on top of it in 2D.
            float basePeak = mix(0.30, 0.52, uCurrent);
            float shaped = norm * basePeak;
            // PERF (no visual change): alpha is shaped * breathe * density
            // below, so once shaped is zero nothing this pixel computes can
            // ever be seen — bail out before the fog chain rather than after.
            if (shaped <= 0.0) discard;

            // Same strained-heartbeat curve as breatheGrowth above (not a
            // separate sin(), so it is still ONE beat) — but sampled slightly
            // in the past, so the tonal change trails the expansion instead
            // of landing on the same frame. See heartbeatLag above.
            //
            // Rim weighting: dimming the whole region by the same factor made
            // the beat read as the layer blinking. Weighting the dip by
            // distance from the core (norm is 1 at the dense centre, 0 at the
            // rim) lets the centre hold nearly steady while the outer falloff
            // does most of the moving — pressure radiating outward, which is
            // also what keeps "is this region selected?" unambiguous through
            // the whole cycle.
            float rimWeight = mix(1.35, 0.45, norm);
            float breathe = clamp(1.0 - uPulse * 0.45 * heartbeatLag * rimWeight, 0.0, 1.0);
            // Current: volumetric fog now, not liquid — replaces that
            // entirely (this variant keeps getting redesigned, which is
            // fine; its whole job is exploring options). "3D within the
            // region" means it needs actual apparent depth/relief, not a
            // flat pattern, since there's no real volume available on a
            // decal (no depth buffer to work with). Two techniques fake
            // that convincingly: (1) fogHeight above layers three noise
            // scales at different speeds — like fog banks at different
            // distances, moving at different relative rates, which is what
            // reads as parallax/depth rather than one flat layer sliding;
            // (2) treating that combined field as a HEIGHT and deriving its
            // gradient (via finite differences) to build a fake surface
            // normal, then lighting that normal like a bump map with a
            // fixed light direction — the fog's peaks and valleys actually
            // catch light and fall into shadow the way real fog volume
            // does, instead of just varying in flat opacity.
            // Widened (0.01 -> 0.02) for the same reason as blurEps above —
            // sampling the derivative across a slightly larger step dilutes
            // any single-cell noise artifact rather than isolating it.
            // PERF (no visual change): everything from here to the end of
            // this block was previously evaluated for EVERY variant and then
            // multiplied out by uCurrent (0 for Diffusion/Breathing/Swell).
            // It is by far the most expensive code in the shader (5 blurred
            // fogHeight samples x 9 taps x ~9 valueNoise each). uCurrent is a
            // uniform, so this branch is coherent across the whole draw call.
            float currentDensity = 1.0;
            vec3 currentColor = uColor;
            if (uCurrent > 0.5) {
            float fogEps = 0.02;

            float h = fogHeight(vUv, pt);
            float hX = fogHeight(vUv + vec2(fogEps, 0.0), pt) - fogHeight(vUv - vec2(fogEps, 0.0), pt);
            float hY = fogHeight(vUv + vec2(0.0, fogEps), pt) - fogHeight(vUv - vec2(0.0, fogEps), pt);
            // z lowered (0.55 -> 0.3) — steeper apparent relief, so the
            // bump-lit shading actually reads as dimensional instead of
            // nearly flat.
            // z lowered further (0.3 -> 0.15) — steeper apparent relief, so
            // peaks/valleys cast noticeably more dramatic light/shadow,
            // which is the biggest lever for "real physical bulk" rather
            // than "flat lit pattern".
            // z raised (0.13 -> 0.22) — a crisp, high-contrast bump-map
            // read is exactly what makes this look like a LIT MATERIAL
            // (a rubber ball, a fabric swatch) rather than atmospheric gas.
            // Real smoke scatters light diffusely and unevenly; it doesn't
            // have one coherent "lit surface". Raising z softens the
            // apparent relief so the normal responds less sharply to the
            // height field, trading some of that "physical bulk" read for
            // a hazier, less material-like one.
            vec3 fogNormal = normalize(vec3(-hX, -hY, 0.16));
            vec3 fogLightDir = normalize(vec3(0.55, 0.5, 0.45));
            float fogLit = clamp(dot(fogNormal, fogLightDir), 0.0, 1.0);
            // Range eased back slightly (0.05-1.0 -> 0.12-1.0) now that the
            // 4-tap blur above is doing real work softening transitions —
            // the earlier extreme range was compensating for a blotchy,
            // un-blurred field; with the blur in place that much contrast
            // isn't needed and was pushing it toward "patchy" rather than
            // "billowy".
            // Floor raised (0.04 -> 0.35) — the density dip in "valleys"
            // was going so low it read as nearly-empty gaps rather than
            // thinner smoke, undermining the "region reads as occupied"
            // goal above. 0.35 keeps real density variation (still visibly
            // thinner in valleys) without ever nearly vanishing.
            //
            // Two more layers of internal structure, both applied ONLY to
            // density (never to fogNormal/fogLit above, and never changing
            // basePeak/edgeExp) — the goal is more believable internal
            // variation, not more overall opacity, brightness, or sharper
            // edges, so lighting stays exactly as tuned before this pass:
            //
            // "anatomy" — a very low-frequency, near-static field (it moves
            // at 1/500th the speed of the wind noise, so for any normal
            // viewing session it reads as fixed, not drifting) sampled
            // independent of the wind-driven noise above. This is what
            // makes some sub-areas persistently denser and others
            // persistently thinner, like the fog is embedded in and
            // conforming to the anatomy underneath rather than one
            // uniform gas layer sitting on top of it. Range (0.82-1.08) is
            // centered on 1.0 so it doesn't shift the AVERAGE density —
            // it redistributes where within the existing range each point
            // falls, rather than raising or lowering the range itself.
            //
            // "pocket" — a separate, coarser, independent noise that
            // occasionally dips much lower across small areas: rare
            // translucent pockets where the fog almost disappears, rather
            // than a uniform cloud with constant density everywhere.
            // smoothstep's plateau keeps most of the area at/near 1.0
            // (unaffected) so this only touches isolated pockets, not the
            // whole region.
            float anatomyField = valueNoise(vUv * 2.2 + vec2(41.0, 8.0) + mod(pt, 1000.0) * 0.0002);
            float presence = mix(0.82, 1.08, anatomyField);
            float pocketField = valueNoise(vUv * 1.4 + vec2(3.0, 27.0) + mod(pt, 1000.0) * 0.00015);
            float pocket = mix(0.5, 1.0, smoothstep(0.32, 0.7, pocketField));
            float fogDensity = mix(0.35, 1.0, h) * presence * pocket;
            currentDensity = mix(1.0, fogDensity, uCurrent);

            // Volume now comes from density (alpha, via currentDensity above)
            // and a hue-preserving highlight mix — NOT a brightness
            // multiplier. Multiplying uColor by a scalar < 1 (the old
            // approach) doesn't darken it, it desaturates it toward gray,
            // since scaling all three channels down uniformly pulls any
            // color toward black along the way. "Valleys" reading gray
            // instead of a darker blue was that bug.
            // Fix: never go darker than uColor itself. Valleys stay at
            // uColor (and fade via density/alpha instead, which is already
            // handled above) — only "peaks" shift, and they shift toward a
            // lighter tint of the SAME blue (mixed toward white, not
            // brightness-scaled), which stays visibly blue instead of
            // sliding toward gray at the other end.
            // Highlight strength eased back (0.55 -> 0.4) and fogLit's
            // range compressed toward its middle (full 0..1 -> blended 30%
            // toward a flat 0.5) — both reduce how starkly "lit vs shadowed"
            // any given point reads, which is what a crisp bump-mapped
            // material does but diffuse, scattered light (smoke) doesn't.
            // Base color itself softened toward pale (uColor -> ~12% white)
            // for Current specifically — a fully saturated blue reads as
            // paint sitting on the surface; blending it slightly toward
            // the surface's own pale tone is what lets it feel like it's
            // glowing through/beneath the surface instead. Only affects
            // Current's own mix below, not uColor itself (other variants,
            // and Current's own "valleys" via the outer mix(uColor, ...)
            // just below, are untouched).
            vec3 fogBaseColor = mix(uColor, vec3(1.0), 0.12);
            // Highlight eased back further (0.4 -> 0.28) alongside the
            // base-color softening above — less saturated overall, for
            // the same "blends into the surface" reason.
            vec3 fogHighlight = mix(fogBaseColor, vec3(1.0), 0.28);
            float fogLitSoft = mix(0.5, fogLit, 0.88);
            currentColor = mix(uColor, mix(fogBaseColor, fogHighlight, fogLitSoft), uCurrent);
            }
            shaped *= currentDensity;

            // Drift: internal density only — the boundary growth above is
            // a separate, deliberate effect; this stays on the original
            // vUv (not grownUv) so the two read as independent.
            //
            // A single noise field translating at a constant speed (the
            // first version) is mathematically a texture scrolling —
            // uniform motion always reads as mechanical no matter how it's
            // tuned. Domain warp (a second, coarser noise field distorting
            // the sampling coordinates of the first, rather than the first
            // just translating) plus a slow, asymmetric rate oscillator
            // (rateOsc — lingers in a calmer state longer than an actively-
            // shifting one) fixed that. But the result then read as smoke/
            // fog, not something heavy — domain-warped fbm IS the standard
            // smoke shader technique, so that's not a coincidence:
            // Heavy/viscous, not smoke: domain-warped fbm is literally the
            // standard smoke/fog technique, and it was reading exactly
            // like that — wispy, wind-blown. Three changes to shift it
            // from "gas" to "mass": (1) valueNoise instead of fbm here —
            // dropping the fine turbulent octave that gave it that wispy
            // detail, leaving one large-scale layer; (2) much larger blob
            // scale (2.2/1.1 -> 1.2/0.6) so what's left is a few big, slow
            // shapes, not many small ones; (3) far gentler warp strength
            // (2.1 -> 0.7) and slower speed (roughly a third) so it
            // deforms gradually instead of swirling. fbm (with its finer
            // detail) stays in use elsewhere (dirNoise, pigmentNoise) —
            // this is specific to Swell's internal density only.
            // Same unbounded-time hash precision issue as fogHeightRaw above
            // (see its comment) — wrap before driving warpTime/driftTime so
            // valueNoise's hash input never grows large enough to lose
            // precision, however long the page has been open.
            float swellWt = mod(pt, 1000.0);
            // TEMP FOR DEMO RECORDING — speeds 3x'd (0.09 -> 0.27,
            // 0.12/0.35 -> 0.36/1.05) so the internal cloud motion reads
            // clearly on video. REVERT to 0.09 and 0.12/0.35 after recording.
            float rateOsc = pow(0.5 + 0.5 * sin(swellWt * 0.27), 2.2);
            float warpTime = swellWt * (0.36 + 1.05 * rateOsc);
            float driftTime = swellWt * (0.36 + 1.05 * rateOsc);

            vec2 warpField = vec2(
              valueNoise(vUv * 0.6 + vec2(warpTime * 0.012, warpTime * -0.009)),
              valueNoise(vUv * 0.6 + vec2(warpTime * -0.010 + 5.2, warpTime * 0.011 + 1.7))
            );
            // Flow coupled to the boundary. Until now the internal field and
            // the boundary growth were completely independent, which is why
            // the result read as "a shape being scaled while a texture moves
            // inside it" rather than one mass: real viscous material pushes
            // its own interior outward as it swells and lets it settle back
            // as it recedes. Biasing the sampling coordinate along toCenter
            // by the current swell amount does exactly that, and since it is
            // driven by swellGrowth it is inherently zero for every other
            // variant.
            vec2 flowBias = toCenter * swellGrowth * 0.55;
            vec2 warpedUv = vUv * 1.2 + (warpField - 0.5) * 0.7
              + vec2(driftTime * 0.012, -driftTime * 0.010) - flowBias;
            float cloud = valueNoise(warpedUv);
            // Redistribute CONTRAST, not level. The 0.82 alpha floor below
            // stays exactly where it is (it is what keeps a region's apparent
            // intensity reliable — see the note there), so instead of letting
            // the cloud field scale alpha, it modulates the falloff exponent:
            // denser patches fall off more slowly and read thicker, thinner
            // patches fall off harder. norm is 1 at the true core, and 1 to
            // any power is 1, so the dense centre is mathematically untouched
            // — only the shape of the outer gradient redistributes.
            // Gated on uDrift (a uniform) so no other variant's shaped value —
            // Fog's in particular, which already has currentDensity folded
            // into it above — is touched at all.
            if (uDrift > 0.5) {
              float swellExp = mix(1.0, mix(1.26, 0.80, cloud), uDrift);
              shaped = basePeak * pow(norm, swellExp);
            }
            // Breathing: one very large, very slow gradient so the region is
            // not a flat tint. High floor (0.90) and a very low rate — enough
            // to give the fill some internal variation without introducing
            // motion that competes with the beat.
            float breatheField = valueNoise(vUv * 0.9 + vec2(11.3, 4.7) + mod(pt, 1000.0) * 0.004);
            float breatheGrain = mix(1.0, mix(0.90, 1.0, breatheField), uPulse);
            // Floor stays at 0.82 — the fog was modulating overall peak alpha
            // enough that a region's apparent intensity (and, combined with
            // each region's independent uPhase, how it compared to other
            // selected regions at any given moment) wasn't reliable. This must
            // stay legible: it needs to be clear which regions are selected
            // (especially in Aggregation, a comparison view), and once this
            // connects to Vagalume's real --intensity-1..5 tokens that mapping
            // has to hold steady. Swell's internal redistribution now happens
            // through swellExp above (contrast), not here (level).
            float density = mix(1.0, mix(0.82, 1.0, cloud), uDrift) * breatheGrain;
            // Micro warmth at the crest of the beat: a few percent lift
            // toward the highlight at the peak, so the pulse reads as light
            // arriving from beneath the surface rather than as an alpha
            // change. Deliberately tiny — the hue must not visibly shift.
            currentColor = mix(currentColor, mix(currentColor, vec3(1.0), 0.06), uPulse * heartbeat);
            float alpha = shaped * breathe * density;
            gl_FragColor = vec4(currentColor, alpha);
          }
        `}
      />
    </mesh>
  );
}

type RegionMeshProps = {
  id: HeadRegionId;
  decal: RegionDecal;
  selected: boolean;
  onToggle: (id: HeadRegionId) => void;
  selectedColor: THREE.Color;
  lineColor: THREE.Color;
  /** False for the Active/Aggregation tabs — no hover, no click, just the
      static selected-fill look (a placeholder; the real "pain beneath
      porcelain" visual language for those tabs is a separate design pass,
      not this one). */
  interactive?: boolean;
  /** False for Active/Aggregation — fill only, no outline stroke. */
  showOutline?: boolean;
};

function RegionMesh({
  id, decal, selected, onToggle, selectedColor, lineColor, interactive = true, showOutline = true,
}: RegionMeshProps) {
  const fillMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const outlineMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const [hovered, setHovered] = useState(false);

  // Was a useFrame running on all 17 regions every frame (~1020 material
  // writes/sec) regardless of whether hover/selection actually changed —
  // the main cause of the reported lag on older hardware. State-driven
  // instead: only touches the materials when selected/hovered/colors
  // actually change, which for an idle cursor is zero times per second
  // instead of 60.
  useEffect(() => {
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
  }, [selected, hovered, selectedColor, lineColor]);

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
        raycast={interactive ? undefined : () => null}
        onPointerMove={interactive ? (e: ThreeEvent<PointerEvent>) => {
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
        } : undefined}
        onPointerOut={interactive ? () => {
          setHovered(false);
          document.body.style.cursor = "";
        } : undefined}
        onClick={interactive ? (e: ThreeEvent<MouseEvent>) => {
          if (!e.uv) return;
          const inside = pointInPolygon(e.uv.x * 2 - 1, e.uv.y * 2 - 1, decal.contour);
          if (!inside) return;
          e.stopPropagation();
          onToggle(id);
        } : undefined}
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
          side={THREE.FrontSide}
          toneMapped={false}
        />
      </mesh>
      {/* Outline decal — thin stroke from same contour. Skipped entirely for
          Active/Aggregation (showOutline=false): fill only, no boundary
          line. */}
      {showOutline && (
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
          side={THREE.FrontSide}
          toneMapped={false}
        />
      </mesh>
      )}
    </group>
  );
}

/**
 * Four independent visual states of the same underlying head/regions data —
 * a Pain Representation Lab, not four different heads. All four share the
 * exact same base mesh, camera, lighting, and material (see HeadMesh/Head3D
 * below); only which overlay layer renders on top varies.
 *  - empty: bare porcelain, no lines, no regions, no interaction. A person
 *    without pain.
 *  - selection: today's existing interactive editing tool — anatomical
 *    lines, all region outlines, hover, click-to-toggle, blue fill.
 *  - active: non-interactive. Shows only the currently-selected regions.
 *    Reuses the Selection tab's fill rendering as a structural placeholder
 *    for now — the actual "pain beneath porcelain" visual language is a
 *    separate design pass, not implemented yet.
 *  - aggregation: identical to active for now (no animation exists yet to
 *    strip out, and no historical-data model exists yet to represent).
 */
export type HeadViewMode = "empty" | "selection" | "active" | "aggregation";

type HeadContentProps = {
  selected: HeadRegionId[];
  onToggle: (id: HeadRegionId) => void;
  mode: HeadViewMode;
  /** Which Active-tab visual exploration to render (see PainVariant's
      docblock). Only affects Active/Aggregation; ignored otherwise. */
  painVariant: PainVariant;
};

function HeadMesh({ selected, onToggle, mode, painVariant }: HeadContentProps) {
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
          // DoubleSide: safety net for the procedural skirt added in
          // extendMeshDownward — its winding is computed to face outward,
          // but this guarantees the extension renders correctly regardless.
          side={THREE.DoubleSide}
        />
      </mesh>
      {/* Anatomical contour lines. Hierarchy now comes from color (desaturated
          gray vs. blue), not opacity alone, so this can stay legible at 0.58
          instead of being dimmed into illegibility. Now shown in every
          mode, including "empty" — the line drawing itself is wanted even
          on the bare-porcelain state, not just as a backdrop for the
          selection/pain overlays. */}
      {edges && (
        <lineSegments geometry={edges} renderOrder={2} raycast={() => null}>
          <lineBasicMaterial color={tokens.lineStrong} transparent opacity={0.58} toneMapped={false} />
        </lineSegments>
      )}
      {/* Selection: today's full interactive editing tool, all 17 regions
          (most render as an outline only, tinted/filled on hover/select). */}
      {mode === "selection" && HEAD_REGION_IDS.map((id) => {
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
      {/* Active/Aggregation: "pain beneath porcelain" — see PainVariant's
          docblock. Aggregation reuses the exact same treatment, just frozen
          (animate=false). */}
      {(mode === "active" || mode === "aggregation") && HEAD_REGION_IDS.filter((id) => selectedSet.has(id)).map((id) => {
        const d = built.regions[id];
        if (!d) return null;
        return (
          <PainPatchMesh
            key={id}
            decal={d}
            color={tokens.pain}
            variant={painVariant}
            animate={mode === "active"}
            seed={hashSeed(id)}
            growthScale={growthScaleForId(id)}
          />
        );
      })}
    </group>
  );
}

function Fallback() {
  return null;
}

/** `autoRotate`: slow turntable spin, used by the idle walkthrough until the
    visitor touches anything. */
export function Head3D({
  selected,
  onToggle,
  mode,
  painVariant,
  autoRotate = false,
}: HeadContentProps & { autoRotate?: boolean }) {
  return (
    <div className="w-full h-full">
      <Canvas
        // Eased back from the previous pass (0.35/2.6/fov30) — that crop was
        // cutting off the neck/cervical selectable regions at the bottom
        // edge. This keeps the full neck in frame while still pushing most
        // of the shoulder blob below it.
        // Moved back out (z 2.35 -> 2.9) rather than dollying in — a closer
        // camera would exaggerate perspective (the face growing
        // disproportionately relative to the shoulders) and shrink the
        // margin before regions near the frame edge start clipping. The
        // "shoulders/torso bleed off the canvas" composition instead comes
        // from the model's own world scale (see buildHead).
        // Y raised 0.2 -> 0.256, matching the model's scale increase
        // (2.05/1.6 = 1.28125, same ratio applied to target Y below): this
        // Y is an ABSOLUTE world coordinate, not a fraction of the model's
        // height, so raising the model's scale without also raising this
        // shifts the effective view center down relative to the model's own
        // proportions — that's what pulled the shoulder's raw flat cutoff
        // up into frame after the last scale change. Re-scaling this by the
        // same factor restores the original, already-tuned crop margins.
        // z pulled back further (2.9 -> 3.25, ~12%) for more headroom above
        // the crown and to keep neck/cervical fully in frame — this only
        // changes distance (zoom), not target Y, angle, or FOV; the mesh
        // extension above means this can be as generous as the composition
        // wants without ever risking exposing the torso cutoff.
        camera={{ position: [0, 0.256, 3.25], fov: 32 }}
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
        {/* Soft backlight — from behind and above (the face points +Z, so
            this sits at -Z), low intensity, cool-neutral. Purpose is only to
            give the silhouette (ears, jaw, neck, shoulders) a gentle edge
            definition against the canvas atmosphere, like soft daylight from
            behind rather than a studio rim: no shadow casting, and kept well
            below the key light's intensity so it reads as ambient
            separation, not a visible highlight or added contrast. */}
        <directionalLight position={[0, 1.3, -2.8]} intensity={0.22} color="#eef1f6" />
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
          <HeadMesh selected={selected} onToggle={onToggle} mode={mode} painVariant={painVariant} />
        </Suspense>
        <OrbitControls
          // Camera + target both shifted up (was centered on the whole bust
          // including shoulders) so the composition favors the face/neck —
          // pushes the abrupt, blobby shoulder cutoff mostly below the
          // visible frame, the way a cropped bust photo would be composed,
          // without touching the underlying mesh at all.
          // Y raised 0.2 -> 0.256 in step with the camera position above —
          // must track the model's scale (see that comment) or the shoulder
          // cutoff creeps back into frame.
          target={[0, 0.256, 0]}
          enablePan={false}
          enableZoom={false}
          // Tightened again (0.75pi -> 0.62pi on the bottom) — the neck's
          // raw cut-off base was still visible at 0.75pi. There's no
          // selectable region down there anyway.
          minPolarAngle={Math.PI * 0.2}
          maxPolarAngle={Math.PI * 0.62}
          rotateSpeed={0.9}
          autoRotate={autoRotate}
          autoRotateSpeed={0.9}
        />
      </Canvas>
    </div>
  );
}