import { useMemo, useRef, useState, useCallback, useEffect, Suspense } from "react";
import { Canvas, useFrame, useLoader, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import headFaceAsset from "@/assets/head-face.obj.asset.json";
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
  bounds: { yTop: number; yBot: number; yBrow: number; yJaw: number; yChin: number; xMax: number };
};

/**
 * The CC0 face-only mesh gives us real facial anatomy (nose, brow, cheek, jaw).
 * We complete the head by fitting a hemispherical cranium to the face boundary,
 * add small ear lobes and a neck cylinder. Everything lives in head-local space:
 *   +Y up, +Z forward (facing the camera), head centred at origin.
 */
function buildHead(faceRaw: THREE.BufferGeometry): BuiltHead {
  // 1. normalise the face mesh to origin + unit-ish scale
  const face = mergeVertices(faceRaw, 1e-4);
  face.computeBoundingBox();
  const bb = face.boundingBox!;
  const cx = (bb.min.x + bb.max.x) / 2;
  const cy = (bb.min.y + bb.max.y) / 2;
  const cz = (bb.min.z + bb.max.z) / 2;
  const height = bb.max.y - bb.min.y;
  const s = 1.6 / height; // target head height ~1.6 units
  const m = new THREE.Matrix4().makeTranslation(-cx, -cy, -cz).premultiply(
    new THREE.Matrix4().makeScale(s, s, s),
  );
  face.applyMatrix4(m);
  face.computeVertexNormals();
  face.computeBoundingBox();
  const fbb = face.boundingBox!;

  const yTop = fbb.max.y;
  const yBot = fbb.min.y;
  const yJaw = yBot + (yTop - yBot) * 0.28;   // jaw line
  const yChin = yBot + (yTop - yBot) * 0.12;  // chin bottom
  const yBrow = yBot + (yTop - yBot) * 0.62;  // brow ridge
  const xMax = Math.max(-fbb.min.x, fbb.max.x);
  const zFront = fbb.max.z;
  const zBack = fbb.min.z;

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
  // BufferGeometryUtils.mergeGeometries handles attribute alignment.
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

  return {
    full,
    regions,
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
  let yMin = Infinity, yMax = -Infinity, zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    if (pos[i + 1] < yMin) yMin = pos[i + 1];
    if (pos[i + 1] > yMax) yMax = pos[i + 1];
    if (pos[i + 2] < zMin) zMin = pos[i + 2];
    if (pos[i + 2] > zMax) zMax = pos[i + 2];
  }
  console.log("[Head3D] merged bounds", { yMin, yMax, zMin, zMax, yChin: b.yChin, yTop: b.yTop, xMax: b.xMax });

  const buckets: Record<HeadRegionId, number[]> = {
    forehead: [], left_temple: [], right_temple: [], left_jaw: [], right_jaw: [],
    left_neck: [], right_neck: [], crown: [], back_head: [],
  };

  const yTop = b.yTop;
  const yCrown = yTop * 0.78;
  const yForeheadTop = yTop * 0.78;
  const yForeheadBot = yTop * 0.45;
  const yTempleTop = yTop * 0.58;
  const yTempleBot = yTop * 0.08;
  const yJaw = b.yJaw;
  const yChin = b.yChin;
  const zMid = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 9;
    const cx = (pos[i0] + pos[i0 + 3] + pos[i0 + 6]) / 3;
    const cy = (pos[i0 + 1] + pos[i0 + 4] + pos[i0 + 7]) / 3;
    const cz = (pos[i0 + 2] + pos[i0 + 5] + pos[i0 + 8]) / 3;
    const nx = (nrm[i0] + nrm[i0 + 3] + nrm[i0 + 6]) / 3;
    const nz = (nrm[i0 + 2] + nrm[i0 + 5] + nrm[i0 + 8]) / 3;

    // Neck: everything below chin
    if (cy < yChin) {
      if (cx >= 0) buckets.left_neck.push(t);
      else buckets.right_neck.push(t);
      continue;
    }

    // Crown: top cap of skull (above forehead, either side of centre line)
    if (cy > yCrown) {
      buckets.crown.push(t);
      continue;
    }

    // Back of head: rear-facing surfaces (normal points backward, behind centre)
    if (cz < zMid && nz < -0.2) {
      buckets.back_head.push(t);
      continue;
    }

    // Forehead: front-facing, between brow and hairline, centred
    if (
      cy >= yForeheadBot &&
      cy <= yForeheadTop &&
      cz > zMid &&
      nz > 0.3 &&
      Math.abs(cx) < b.xMax * 0.55
    ) {
      buckets.forehead.push(t);
      continue;
    }

    // Temples: side of head, roughly at eye-line height, normal pointing sideways
    if (
      cy >= yTempleBot &&
      cy <= yTempleTop &&
      Math.abs(nx) > 0.4 &&
      Math.abs(cx) > b.xMax * 0.4
    ) {
      if (cx > 0) buckets.left_temple.push(t);
      else buckets.right_temple.push(t);
      continue;
    }

    // Jaw: lower face, front-ish, below temple level
    if (cy < yJaw && cy >= yChin && (cz > zMid * 0.5 || nz > 0)) {
      if (cx >= 0) buckets.left_jaw.push(t);
      else buckets.right_jaw.push(t);
      continue;
    }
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
  if (typeof console !== "undefined") {
    console.log(
      "[Head3D] region tri counts",
      Object.fromEntries(HEAD_REGION_IDS.map((id) => [id, buckets[id].length])),
    );
  }
  return out;
}

/* ---------- React components ---------- */

function useHeadGeometry(): BuiltHead | null {
  // OBJLoader returns a Group; extract the merged BufferGeometry.
  const group = useLoader(OBJLoader, headFaceAsset.url);
  return useMemo(() => {
    let face: THREE.BufferGeometry | null = null;
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && !face) {
        face = (obj as THREE.Mesh).geometry as THREE.BufferGeometry;
      }
    });
    if (!face) return null;
    return buildHead(face);
  }, [group]);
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
        return (
          <RegionMesh
            key={id}
            id={id}
            geometry={g}
            selected={selectedSet.has(id)}
            onToggle={onToggle}
            selectedColor={tokens.selected}
            glowColor={tokens.glow}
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
          minPolarAngle={Math.PI * 0.1}
          maxPolarAngle={Math.PI * 0.9}
          rotateSpeed={0.9}
        />
      </Canvas>
    </div>
  );
}