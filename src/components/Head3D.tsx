import { useMemo, useRef, useState, useEffect, Suspense } from "react";
import { Canvas, useFrame, useLoader, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DecalGeometry } from "three/examples/jsm/geometries/DecalGeometry.js";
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
      base: toThreeColor(cssVar("--surface", "oklch(0.94 0.015 255)")),
      selected: toThreeColor(cssVar("--head-selected", "oklch(0.66 0.19 258)")),
    }),
    [],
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
};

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

  const full = face.toNonIndexed();
  full.computeVertexNormals();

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

function roundedRect(w: number, h: number, r: number, n = 10): THREE.Vector2[] {
  // Returns a rounded rectangle polygon centred at origin, half-extents (w, h).
  const pts: THREE.Vector2[] = [];
  const corners: Array<[number, number, number]> = [
    [ w - r,  h - r, 0],           // top-right, angle 0 -> PI/2
    [-w + r,  h - r, Math.PI / 2], // top-left
    [-w + r, -h + r, Math.PI],     // bot-left
    [ w - r, -h + r, Math.PI * 1.5], // bot-right
  ];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= n; i++) {
      const a = a0 + (Math.PI / 2) * (i / n);
      pts.push(new THREE.Vector2(cx + Math.cos(a) * r, cy + Math.sin(a) * r));
    }
  }
  return pts;
}

function trapezoid(topW: number, botW: number, h: number, r = 0.08): THREE.Vector2[] {
  // Rounded trapezoid centred at origin, height 2h.
  const pts: THREE.Vector2[] = [];
  const n = 5;
  // top edge (right to left)
  pts.push(new THREE.Vector2( topW - r,  h));
  pts.push(new THREE.Vector2(-topW + r,  h));
  // top-left corner
  for (let i = 1; i <= n; i++) {
    const t = i / (n + 1);
    const a = Math.PI / 2 + t * Math.PI / 2;
    pts.push(new THREE.Vector2(-topW + r + Math.cos(a) * r, h - r + Math.sin(a) * r));
  }
  // left slope
  pts.push(new THREE.Vector2(-botW + r, -h + r));
  // bottom-left corner
  for (let i = 1; i <= n; i++) {
    const t = i / (n + 1);
    const a = Math.PI + t * Math.PI / 2;
    pts.push(new THREE.Vector2(-botW + r + Math.cos(a) * r, -h + r + Math.sin(a) * r));
  }
  pts.push(new THREE.Vector2( botW - r, -h));
  // bottom-right corner
  for (let i = 1; i <= n; i++) {
    const t = i / (n + 1);
    const a = -Math.PI / 2 + t * Math.PI / 2;
    pts.push(new THREE.Vector2( botW - r + Math.cos(a) * r, -h + r + Math.sin(a) * r));
  }
  // right slope
  pts.push(new THREE.Vector2( topW - r, h - r));
  // top-right corner
  for (let i = 1; i <= n; i++) {
    const t = i / (n + 1);
    const a = 0 + t * Math.PI / 2;
    pts.push(new THREE.Vector2( topW - r + Math.cos(a) * r, h - r + Math.sin(a) * r));
  }
  return pts;
}

function ellipse(w: number, h: number, n = 40): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push(new THREE.Vector2(Math.cos(a) * w, Math.sin(a) * h));
  }
  return pts;
}

/**
 * Ellipse perturbed by two low-frequency sine harmonics, so the outline
 * reads as a natural, slightly irregular blob instead of a geometric oval.
 * Deterministic (no randomness) and low-amplitude so it still closes cleanly.
 */
function organicOval(w: number, h: number, wobble = 0.06, n = 56): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = 1 + wobble * Math.sin(a * 3 + 0.7) * 0.5 + wobble * Math.cos(a * 5 - 1.1) * 0.5;
    pts.push(new THREE.Vector2(Math.cos(a) * w * r, Math.sin(a) * h * r));
  }
  return pts;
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
      // Old bounds: X ±0.28W, Y between hairline (t0.12) and brow (t0.24).
      // Depth tuned per-region (was a flat W*2 that punched through to the back of the head).
      // Forehead is relatively flat, so a modest depth is enough.
      id: "forehead",
      from:    V(0, Y(0.18), W * 4),
      toward:  V(0, Y(0.18), 0),
      direction: V(0, 0, -1),
      up:        V(0, 1, 0),
      size:      V(W * 0.66, H * 0.1714, W * 0.5),
      contour:   roundedRect(0.85, 0.7, 0.25),
    },
    {
      // Enlarged ~12% vs. the first pass (both box and contour) per feedback
      // that it read too small. Mildly irregular blob (organicOval) so the
      // border doesn't look geometric. back_head_upper and the temples are
      // pulled in slightly below to keep a clean handoff instead of a
      // doubled-up overlap now that crown claims more of the scalp.
      id: "crown",
      from:    V(0, W * 6, 0),
      toward:  V(0, b.yTop, 0),
      direction: V(0, -1, 0),
      up:        V(0, 0, -1),
      size:      V(W * 0.58, W * 0.62, H * 0.42),
      contour:   organicOval(0.9, 0.84, 0.06),
    },
    {
      // Occipital half of the old "back_head": the upper, rounder part of the
      // skull, just below the crown. Pulled down slightly (Y 0.23 -> 0.25)
      // and shrunk a touch so the now-bigger crown doesn't double up with it.
      // Depth bumped for margin (0.6W -> 0.75W).
      id: "back_head_upper",
      from:    V(0, Y(0.25), -W * 4),
      toward:  V(0, Y(0.25), 0),
      direction: V(0, 0, 1),
      up:        V(0, 1, 0),
      size:      V(W * 0.58, H * 0.24, W * 0.75),
      contour:   roundedRect(0.85, 0.85, 0.32),
    },
    {
      // Suboccipital region: new. Extends further down than the old back_head
      // ever did, toward the upper cervical area, to cover the muscle
      // attachments at the base of the skull where tension headaches often
      // start. Meets back_head_upper above and the neck regions below.
      // Depth bumped for margin (0.65W -> 0.8W).
      id: "back_head_lower",
      from:    V(0, Y(0.47), -W * 4),
      toward:  V(0, Y(0.47), 0),
      direction: V(0, 0, 1),
      up:        V(0, 1, 0),
      size:      V(W * 0.5647, H * 0.24, W * 0.8),
      contour:   roundedRect(0.85, 0.8, 0.28),
    },
  ];

  for (const side of [1, -1] as const) {
    // Old bounds: side plane, Z 0.125W ± 0.175W, Y between hairline (t0.12) and brow (t0.24).
    // Depth tuned per-region (was a flat W*2 that crossed to the opposite side).
    // The temple wraps around a tightly curved part of the skull, so it needs more
    // depth than a flat region — but still well short of reaching the other temple (~2W away).
    // Contour trimmed slightly on top (0.85 -> 0.78) since the enlarged crown now
    // reaches a bit further down and would otherwise double up at the seam.
    defs.push({
      id: side === 1 ? "left_temple" : "right_temple",
      from:    V(side * W * 4, Y(0.18), W * 0.125),
      toward:  V(0,             Y(0.18), W * 0.125),
      direction: V(-side, 0, 0),
      up:        V(0, 1, 0),
      size:      V(W * 0.4667, H * 0.1412, W * 0.8),
      contour:   ellipse(0.75, 0.78),
    });
  }

  for (const side of [1, -1] as const) {
    // Mandible body only — deliberately NOT trying to reach the ramus/angle
    // near the ear anymore. A single flat decal box can't wrap that corner
    // without over-extending the whole shape (since the decal texture is
    // stretched across the full box footprint), which is what was pushing
    // it into overlap territory with the neck/cervical regions at the back.
    // Pulled forward and shrunk (0.62W -> 0.5W, less tilt) so it ends
    // earlier — a smaller, fully-closed shape over the front mandible
    // instead of a bigger one that reaches further but overlaps or gapes.
    defs.push({
      id: side === 1 ? "left_jaw" : "right_jaw",
      from:    V(side * W * 2.2, Y(0.50), W * 2.5),
      toward:  V(side * W * 0.38, Y(0.53), W * 0.36),
      direction: new THREE.Vector3(-side * 0.18, 0, -1).normalize(),
      up:        V(0, 1, 0),
      size:      V(W * 0.5, H * 0.22, W * 0.9),
      contour:   roundedRect(0.5, 0.58, 0.2),
    });
  }

  for (const side of [1, -1] as const) {
    // Anterior/lateral neck (front strip + SCM). Top edge pulled down
    // slightly (0.72 unchanged) to keep a clean, non-overlapping handoff
    // with the jaw's new, slightly higher bottom edge.
    defs.push({
      id: side === 1 ? "left_neck" : "right_neck",
      from:    V(side * W * 1.0, Y(0.72), W * 3),
      toward:  V(side * W * 0.17, Y(0.72), 0),
      direction: new THREE.Vector3(-side * 0.35, 0, -1).normalize(),
      up:        V(0, 1, 0),
      size:      V(W * 0.26, H * 0.24, W * 0.6),
      contour:   roundedRect(0.8, 0.85, 0.2),
    });
  }

  for (const side of [1, -1] as const) {
    // New: posterior neck / cervical spine region — paraspinal muscles along
    // the cervical spine, mirroring left_neck/right_neck but on the back of
    // the neck. Sits directly below back_head_lower, same front/back split
    // pattern as forehead vs. back_head_*. Anchor pushed further forward
    // (toward Z 0 -> 0.18W) and depth deepened again (0.72W -> 0.95W) — the
    // box's forward extent wasn't reaching the front transition where
    // cervical meets neck/SCM, so that edge of the contour had no surface
    // to render on. Corner radius bumped (0.2 -> 0.28) for a rounder shape.
    defs.push({
      id: side === 1 ? "left_cervical" : "right_cervical",
      from:    V(side * W * 1.0, Y(0.72), -W * 3),
      toward:  V(side * W * 0.16, Y(0.72), W * 0.18),
      direction: new THREE.Vector3(-side * 0.3, 0, 1).normalize(),
      up:        V(0, 1, 0),
      size:      V(W * 0.38, H * 0.24, W * 0.95),
      contour:   roundedRect(0.8, 0.85, 0.28),
    });
  }

  for (const side of [1, -1] as const) {
    // New: eye / orbital region. One decal per side covers the eyelids, the
    // socket rim and reads as "behind the eye" for retro-orbital pain — the
    // mesh has no separate eyelid/socket topology to target sub-parts
    // individually, so this is a single symbolic area per side, same as the
    // rest of the map. Depth widened (0.4W -> 0.6W) and height given a
    // little more room (0.1H -> 0.13H) — the socket is a concavity behind
    // the protruding brow bone, and the old shallow depth window couldn't
    // contain both, leaving the outline open where the surface dipped
    // outside the box.
    defs.push({
      id: side === 1 ? "left_eye" : "right_eye",
      from:    V(side * W * 0.22, Y(0.295), W * 4),
      toward:  V(side * W * 0.22, Y(0.295), 0),
      direction: V(0, 0, -1),
      up:        V(0, 1, 0),
      size:      V(W * 0.34, H * 0.13, W * 0.6),
      contour:   ellipse(0.85, 0.8),
    });
  }

  const out: Record<HeadRegionId, RegionDecal | null> = {
    forehead: null, left_temple: null, right_temple: null,
    left_eye: null, right_eye: null,
    left_jaw: null, right_jaw: null, left_neck: null, right_neck: null,
    left_cervical: null, right_cervical: null,
    crown: null, back_head_upper: null, back_head_lower: null,
  };

  for (const def of defs) {
    const anchor = anchorOnSurface(surface, def.from, def.toward);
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

function makeDecal(
  surface: THREE.Mesh,
  def: RegionDef,
): RegionDecal | null {
  const euler = orientationEuler(def.direction, def.up);
  // Small surface offset via polygonOffset on the material; do NOT nudge
  // the projector origin, since that would shrink the projected footprint.
  const geom = new DecalGeometry(surface, def.anchor, euler, def.size);
  if (!geom.attributes.position || geom.attributes.position.count === 0) return null;

  const fillTex = drawContourTexture(def.contour, { fill: true, stroke: false });
  const outlineTex = drawContourTexture(def.contour, { fill: false, stroke: true });

  // Fill and outline use the same DecalGeometry — cheap to reuse.
  return {
    outlineGeom: geom,
    fillGeom: geom,
    outlineTex,
    fillTex,
  };
}

function drawContourTexture(
  contour: THREE.Vector2[],
  opts: { fill: boolean; stroke: boolean },
): THREE.CanvasTexture {
  const S = 512;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, S, S);

  // Contour is in [-1, 1]. Map to [pad, S-pad] with a small padding so the
  // stroke never gets clipped by the canvas edge.
  const pad = 12;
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
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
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
    const face = new THREE.BufferGeometry();
    face.setAttribute("position", new THREE.BufferAttribute(positions, 3));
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
      {/* Fill decal — surface-projected, tinted, alpha from contour. */}
      <mesh
        geometry={decal.fillGeom}
        renderOrder={4}
        onPointerOver={(e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation();
          setHovered(true);
          document.body.style.cursor = "pointer";
        }}
        onPointerOut={() => {
          setHovered(false);
          document.body.style.cursor = "";
        }}
        onClick={(e: ThreeEvent<MouseEvent>) => {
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
      {/* Silhouette fill, fully opaque — toThreeColor() only extracts RGB
          from the CSS var, discarding its alpha channel, so this material's
          own opacity is the real (and only) opacity control. */}
      <mesh geometry={built.full} raycast={() => null}>
        <meshBasicMaterial color={tokens.base} transparent opacity={1} depthWrite toneMapped={false} />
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
      <Canvas camera={{ position: [0, 0.05, 3.2], fov: 32 }} dpr={[1, 2]}>
        <ambientLight intensity={1} />
        <Suspense fallback={<Fallback />}>
          <HeadMesh selected={selected} onToggle={onToggle} />
        </Suspense>
        <OrbitControls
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