import { useMemo, useRef, useState, useEffect, Suspense } from "react";
import { Canvas, useFrame, useLoader, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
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
      glow: toThreeColor(cssVar("--head-selected-glow", "oklch(0.78 0.16 258)")),
    }),
    [],
  );
}

/* ---------- build the full head geometry ---------- */

type BuiltHead = {
  full: THREE.BufferGeometry;                       // whole head+neck for base + edges
  regions: Record<HeadRegionId, THREE.BufferGeometry | null>;
  regionEdges: Record<HeadRegionId, THREE.BufferGeometry | null>;
  bounds: { yTop: number; yBot: number; yBrow: number; yJaw: number; yChin: number; xMax: number };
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
  const H = yTop - yBot;
  const xMax = Math.max(Math.abs(nb.min.x), Math.abs(nb.max.x));
  const yJaw = yTop - H * 0.78;
  const yChin = yTop - H * 0.90;
  const yBrow = yTop - H * 0.40;
  const zFront = nb.max.z;
  const zBack = nb.min.z;

  /* ---------- 2. cranium: ellipsoidal cap behind the face ---------- */
  // Head radii — width, height, depth (front-to-back). Depth is large so the
  // occiput is well behind the face plane, matching a real skull profile.
  // Cranium sits BEHIND the face plane so the face mesh remains visible from the front.
  const rx = xMax * 1.02;
  const ryTop = yTop * 1.05;
  const ryBot = Math.abs(yJaw) * 0.7;
  const rzFront = xMax * 0.08;                    // barely pokes in front of ear line
  const rzBack = Math.abs(zBack) + xMax * 1.15;   // deep occiput

  const cranium = new THREE.SphereGeometry(1, 40, 28);
  // shift the sphere origin backward, then non-uniformly scale
  const cranShift = -xMax * 0.35;
  // Convert to non-uniform ellipsoid with different +Z / -Z radii by editing positions.
  {
    const pos = cranium.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ry = y >= 0 ? ryTop : ryBot;
      const rz = z >= 0 ? rzFront : rzBack;
      pos.setXYZ(i, x * rx, y * ry, z * rz + cranShift);
    }
    pos.needsUpdate = true;
  }
  cranium.computeVertexNormals();

  /* ---------- 3. ears: small flattened ellipsoids on the sides ---------- */
  const buildEar = (side: 1 | -1) => {
    const ear = new THREE.SphereGeometry(1, 16, 12);
    const yEar = (yBrow + yJaw) / 2 + (yTop - yBot) * 0.04;
    const zEar = -xMax * 0.15; // ears sit slightly behind the face plane
    const earPos = ear.attributes.position;
    for (let i = 0; i < earPos.count; i++) {
      const x = earPos.getX(i);
      const y = earPos.getY(i);
      const z = earPos.getZ(i);
      // flat against skull, small oval, tucked back
      earPos.setXYZ(i, x * 0.035, y * 0.11, z * 0.075);
    }
    earPos.needsUpdate = true;
    ear.translate(side * xMax * 0.92, yEar, zEar);
    ear.computeVertexNormals();
    return ear;
  };
  const earL = buildEar(1);
  const earR = buildEar(-1);

  /* ---------- 4. neck: tapered cylinder below the jaw ---------- */
  const neckR = xMax * 0.5;
  const neckH = (yTop - yBot) * 0.35;
  const neckTopY = yChin + 0.02;
  const neck = new THREE.CylinderGeometry(neckR * 0.9, neckR * 1.05, neckH, 28, 2, true);
  neck.translate(0, neckTopY - neckH / 2, -xMax * 0.1);

  /* ---------- 5. merge everything into one geometry ---------- */
  const parts = [face, cranium, earL, earR, neck].map((g) => {
    const cloned = g.clone();
    // Ensure they all have the same attributes: position + normal only
    const keep = ["position", "normal"];
    for (const k of Object.keys(cloned.attributes)) {
      if (!keep.includes(k)) cloned.deleteAttribute(k);
    }
    if (!cloned.attributes.normal) cloned.computeVertexNormals();
    return cloned.toNonIndexed(); // simplifies merging
  });

  const full = mergePositions(parts);
  full.computeVertexNormals();

  /* ---------- 6. paint region submeshes ---------- */
  const regions = paintRegions(full, { yTop, yBot, yBrow, yJaw, yChin, xMax, zFront, zBack });
  if (typeof window !== "undefined") {
    // eslint-disable-next-line no-console
    console.log("[Head3D] bounds", { yTop, yBot, xMax });
    for (const id of HEAD_REGION_IDS) {
      // eslint-disable-next-line no-console
      console.log("[Head3D] count", id, regions[id]?.attributes.position.count ?? 0);
    }
  }

  /* ---------- 7. boundary outlines for each region ---------- */
  const regionEdges: Record<HeadRegionId, THREE.BufferGeometry | null> = {
    forehead: null, left_temple: null, right_temple: null, left_jaw: null,
    right_jaw: null, left_neck: null, right_neck: null, crown: null, back_head: null,
  };
  const surfaceMesh = new THREE.Mesh(full);
  for (const id of HEAD_REGION_IDS) {
    const g = regions[id];
    if (g) regionEdges[id] = boundaryEdges(g, surfaceMesh);
  }

  return {
    full,
    regions,
    regionEdges,
    bounds: { yTop, yBot, yBrow, yJaw, yChin, xMax },
  };
}

/** Merge a set of non-indexed geometries that only have position + normal. */
function mergePositions(geoms: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalPos = 0;
  for (const g of geoms) totalPos += g.attributes.position.count;
  const positions = new Float32Array(totalPos * 3);
  const normals = new Float32Array(totalPos * 3);
  let offset = 0;
  for (const g of geoms) {
    const p = g.attributes.position.array as ArrayLike<number>;
    const n = g.attributes.normal.array as ArrayLike<number>;
    for (let i = 0; i < p.length; i++) positions[offset * 3 + i] = p[i];
    for (let i = 0; i < n.length; i++) normals[offset * 3 + i] = n[i];
    offset += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  return out;
}

/**
 * Assign every triangle of the merged head to one region (or none) based on
 * the position of its centroid in head-local coords. Follows anatomy, not
 * simple horizontal/vertical bands.
 */
function paintRegions(
  geom: THREE.BufferGeometry,
  b: { yTop: number; yBot: number; yBrow: number; yJaw: number; yChin: number; xMax: number; zFront: number; zBack: number },
): Record<HeadRegionId, THREE.BufferGeometry | null> {
  const pos = geom.attributes.position.array as Float32Array;
  const nrm = geom.attributes.normal.array as Float32Array;
  const triCount = pos.length / 9;

  const buckets: Record<HeadRegionId, number[]> = {
    forehead: [], left_temple: [], right_temple: [], left_jaw: [], right_jaw: [],
    left_neck: [], right_neck: [], crown: [], back_head: [],
  };

  // Bounds come from the loaded head mesh (crown at yTop, chin/neck stub at
  // yBot). Composite adds a cranium sphere just above yTop and a neck
  // cylinder just below yBot.
  const yTop      = b.yTop;
  const yBot      = b.yBot;
  const H         = yTop - yBot;
  const W         = b.xMax;
  const gap       = H * 0.012;
  // The loaded model is a full bust: head + neck + shoulders. Anatomy is
  // measured as fractions of the full model height H, then anchored to yTop.
  const yCrownBot = yTop + H * 0.00;   // strictly above the face mesh top
  const yHairline = yTop - H * 0.12;
  const yBrow     = yTop - H * 0.24;   // eyebrows
  const yJawTop   = yTop - H * 0.38;   // cheekbones / top of jaw
  const yChin     = yTop - H * 0.55;   // bottom of chin
  const yNeckTop  = yTop - H * 0.55;   // below chin
  const yNeckBot  = yTop - H * 0.78;   // where the neck meets the shoulders
  const xForeheadMax = W * 0.30;
  const xTempleIn = W * 0.28;
  const xEarMin   = W * 0.68;
  const xEarMax   = W * 0.99;
  const yEarLo    = yTop - H * 0.42;
  const yEarHi    = yTop - H * 0.24;

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 9;
    const cx = (pos[i0]     + pos[i0 + 3] + pos[i0 + 6]) / 3;
    const cy = (pos[i0 + 1] + pos[i0 + 4] + pos[i0 + 7]) / 3;
    const cz = (pos[i0 + 2] + pos[i0 + 5] + pos[i0 + 8]) / 3;
    const nx = (nrm[i0]     + nrm[i0 + 3] + nrm[i0 + 6]) / 3;
    const ny = (nrm[i0 + 1] + nrm[i0 + 4] + nrm[i0 + 7]) / 3;
    const nz = (nrm[i0 + 2] + nrm[i0 + 5] + nrm[i0 + 8]) / 3;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    const nFront = nz / nLen;
    const nUp    = ny / nLen;
    const nSide  = Math.abs(nx) / nLen;
    const isLeft = cx >= 0;
    const ax = Math.abs(cx);

    // 0. Ears — excluded from all regions.
    if (ax >= xEarMin && ax <= xEarMax && cy >= yEarLo && cy <= yEarHi && nSide > 0.55) {
      continue;
    }

    // 1. Crown — top cap (upper cranium sphere).
    if (cy > yCrownBot && nUp > 0.7) {
      buckets.crown.push(t);
      continue;
    }

    // 2. Back of head — rear cranium from crown down to skull base.
    if (
      cz < -W * 0.05 && nFront < -0.15 &&
      cy > yJawTop + gap
    ) {
      buckets.back_head.push(t);
      continue;
    }

    // 3. Forehead — front-centre band, top of the face.
    if (
      nFront > 0.5 &&
      cy >= yBrow + gap && cy <= yHairline - gap &&
      ax < xForeheadMax - gap
    ) {
      buckets.forehead.push(t);
      continue;
    }

    // 4. Temples — lateral strip from below hairline to top of jaw,
    //    in front of the ears, on the side of the head.
    if (
      nSide > 0.35 &&
      cy >= yJawTop && cy <= yHairline &&
      ax >= xTempleIn && ax <= xEarMin &&
      cz > -W * 0.05
    ) {
      (isLeft ? buckets.left_temple : buckets.right_temple).push(t);
      continue;
    }

    // 5. Jaw — lower-lateral face (cheek + jawbone), face-forward only,
    //    excluding lips/chin centre and staying above the chin.
    if (
      nFront > 0.25 &&
      cy >= yChin + gap && cy <= yJawTop - gap &&
      ax >= W * 0.14 && ax <= W * 0.55 &&
      cz > -W * 0.05
    ) {
      (isLeft ? buckets.left_jaw : buckets.right_jaw).push(t);
      continue;
    }

    // 6. Neck — front/side of the neck below the chin, above the shoulders.
    if (
      cy <= yNeckTop && cy >= yNeckBot &&
      ax > W * 0.03 && ax < W * 0.35 &&
      cz > -W * 0.15
    ) {
      (isLeft ? buckets.left_neck : buckets.right_neck).push(t);
      continue;
    }

    // Anything else (nose, lips, chin front, cheeks, ear interior) is visible
    // but not selectable.
  }

  const out: Record<HeadRegionId, THREE.BufferGeometry | null> = {
    forehead: null, left_temple: null, right_temple: null, left_jaw: null,
    right_jaw: null, left_neck: null, right_neck: null, crown: null, back_head: null,
  };
  for (const id of HEAD_REGION_IDS) {
    const tris = buckets[id];
    if (tris.length === 0) continue;
    const positions = new Float32Array(tris.length * 9);
    const normals = new Float32Array(tris.length * 9);
    for (let k = 0; k < tris.length; k++) {
      const src = tris[k] * 9;
      for (let j = 0; j < 9; j++) {
        positions[k * 9 + j] = pos[src + j];
        normals[k * 9 + j] = nrm[src + j];
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    out[id] = g;
  }
  return out;
}

/**
 * Compute the boundary edge loop of a non-indexed triangle patch. Any edge
 * that appears in exactly one triangle of the patch is a boundary edge.
 * Returns a BufferGeometry suitable for THREE.LineSegments.
 */
function boundaryEdges(
  patch: THREE.BufferGeometry,
  surface: THREE.Mesh,
): THREE.BufferGeometry {
  const p = patch.attributes.position.array as Float32Array;
  const triCount = p.length / 9;
  // Quantize vertices so shared edges match despite float noise.
  const q = 1e4;
  const key = (x: number, y: number, z: number) =>
    `${Math.round(x * q)},${Math.round(y * q)},${Math.round(z * q)}`;
  type V3 = [number, number, number];
  const vertPos = new Map<string, V3>();
  const edgeCount = new Map<string, number>();
  const edgeEnds = new Map<string, [string, string]>();
  const addEdge = (a: V3, b: V3) => {
    const ka = key(a[0], a[1], a[2]);
    const kb = key(b[0], b[1], b[2]);
    vertPos.set(ka, a);
    vertPos.set(kb, b);
    const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1);
    if (!edgeEnds.has(k)) edgeEnds.set(k, [ka, kb]);
  };
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const A: V3 = [p[o], p[o + 1], p[o + 2]];
    const B: V3 = [p[o + 3], p[o + 4], p[o + 5]];
    const C: V3 = [p[o + 6], p[o + 7], p[o + 8]];
    addEdge(A, B);
    addEdge(B, C);
    addEdge(C, A);
  }

  // Build adjacency graph from boundary edges only.
  const adj = new Map<string, string[]>();
  for (const [k, n] of edgeCount) {
    if (n !== 1) continue;
    const [ka, kb] = edgeEnds.get(k)!;
    (adj.get(ka) ?? adj.set(ka, []).get(ka)!).push(kb);
    (adj.get(kb) ?? adj.set(kb, []).get(kb)!).push(ka);
  }

  // Chain boundary edges into ordered polylines (may be open or closed).
  const visited = new Set<string>();
  const chains: { pts: V3[]; closed: boolean }[] = [];
  for (const start of adj.keys()) {
    if (visited.has(start)) continue;
    const keys: string[] = [];
    let prev: string | null = null;
    let cur: string | null = start;
    let guard = 0;
    while (cur && !visited.has(cur) && guard++ < 200000) {
      visited.add(cur);
      keys.push(cur);
      const next: string | undefined = (adj.get(cur) ?? []).find(
        (n) => n !== prev && !visited.has(n),
      );
      prev = cur;
      cur = next ?? null;
    }
    if (keys.length < 4) continue;
    // Closed if the last vertex is adjacent to the start vertex.
    const closed = (adj.get(keys[keys.length - 1]) ?? []).includes(keys[0]);
    chains.push({ pts: keys.map((k) => vertPos.get(k)!), closed });
  }

  // Chaikin corner-cutting, 2 iterations, closed loops.
  const chaikin = (pts: V3[], closed: boolean): V3[] => {
    const out: V3[] = [];
    const n = pts.length;
    if (n < 2) return pts;
    if (!closed) out.push(pts[0]);
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25, a[2] * 0.75 + b[2] * 0.25]);
      out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75, a[2] * 0.25 + b[2] * 0.75]);
    }
    if (!closed) out.push(pts[n - 1]);
    return out;
  };

  // Snap each smoothed vertex back onto the head surface by raycasting from
  // outside toward the head centre through the point.
  const raycaster = new THREE.Raycaster();
  const centre = new THREE.Vector3(0, 0, 0);
  const snap = (v: V3): V3 => {
    const p = new THREE.Vector3(v[0], v[1], v[2]);
    const dir = p.clone().sub(centre).normalize();
    const origin = p.clone().add(dir.clone().multiplyScalar(2));
    raycaster.set(origin, dir.clone().negate());
    const hits = raycaster.intersectObject(surface, false);
    if (hits.length > 0) {
      const h = hits[0].point;
      return [h.x, h.y, h.z];
    }
    return v;
  };

  const segs: number[] = [];
  const MAX_SEG = 0.12; // world units; drop long jumps across mesh gaps
  for (const chain of chains) {
    let pts = chaikin(chaikin(chain.pts, chain.closed), chain.closed);
    pts = pts.map(snap);
    const n = pts.length;
    const last = chain.closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
      if (dx * dx + dy * dy + dz * dz > MAX_SEG * MAX_SEG) continue;
      segs.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(new Float32Array(segs), 3));
  return geom;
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
  geometry: THREE.BufferGeometry;
  selected: boolean;
  onToggle: (id: HeadRegionId) => void;
  selectedColor: THREE.Color;
  glowColor: THREE.Color;
};

function RegionMesh({ id, geometry, selected, onToggle, selectedColor, glowColor }: RegionMeshProps) {
  const matRef = useRef<THREE.MeshBasicMaterial>(null);
  const [hovered, setHovered] = useState(false);

  useFrame(({ clock }) => {
    if (!matRef.current) return;
    const t = clock.getElapsedTime();
    if (selected) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 2.2);
      matRef.current.color.copy(selectedColor).lerp(glowColor, pulse * 0.55);
      matRef.current.opacity = 0.55 + pulse * 0.2;
    } else {
      matRef.current.color.copy(selectedColor);
      matRef.current.opacity = hovered ? 0.18 : 0.0;
    }
  });

  return (
    <mesh
      geometry={geometry}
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
        ref={matRef}
        transparent
        opacity={0}
        side={THREE.DoubleSide}
        depthWrite={false}
        polygonOffset
        polygonOffsetFactor={-2}
      />
    </mesh>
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
    () => (built ? new THREE.EdgesGeometry(built.full, 18) : null),
    [built],
  );

  useEffect(() => {
    return () => {
      edges?.dispose();
      if (built) {
        built.full.dispose();
        for (const g of Object.values(built.regions)) g?.dispose();
        for (const g of Object.values(built.regionEdges)) g?.dispose();
      }
    };
  }, [built, edges]);

  if (!built) return null;

  return (
    <group rotation={[0, 0, 0]}>
      {/* Silhouette fill — near-background, mostly to occlude far-side lines */}
      <mesh geometry={built.full} raycast={() => null}>
        <meshBasicMaterial color={tokens.base} transparent opacity={0.12} depthWrite />
      </mesh>
      {/* Anatomical contour lines */}
      {edges && (
        <lineSegments geometry={edges} renderOrder={2} raycast={() => null}>
          <lineBasicMaterial color={tokens.lineStrong} transparent opacity={0.85} />
        </lineSegments>
      )}
      {/* Selectable regions on the actual head surface */}
      {HEAD_REGION_IDS.map((id) => {
        const g = built.regions[id];
        if (!g) return null;
        // DEBUG: color-code each region so we can see boundaries at a glance.
        const debugColors: Record<HeadRegionId, string> = {
          forehead: "#ff5555",
          left_temple: "#55ff55",
          right_temple: "#5555ff",
          left_jaw: "#ffff55",
          right_jaw: "#ff55ff",
          left_neck: "#55ffff",
          right_neck: "#ffaa00",
          crown: "#aa00ff",
          back_head: "#00aaff",
        };
        return (
          <>
          <mesh key={id + "-dbg"} geometry={g} raycast={() => null} renderOrder={1}>
            <meshBasicMaterial color={debugColors[id]} transparent opacity={0.45} depthWrite={false} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-2} />
          </mesh>
          <RegionMesh
            key={id}
            id={id}
            geometry={g}
            selected={selectedSet.has(id)}
            onToggle={onToggle}
            selectedColor={tokens.selected}
            glowColor={tokens.glow}
          />
          </>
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
          minPolarAngle={Math.PI * 0.1}
          maxPolarAngle={Math.PI * 0.9}
          rotateSpeed={0.9}
        />
      </Canvas>
    </div>
  );
}