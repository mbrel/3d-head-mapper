import { useMemo, useRef, useState, useEffect, Suspense } from "react";
import { Canvas, useFrame, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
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
 * Fully procedural head: an ellipsoid skull with a slightly flattened face
 * plane, a subtle nose bump and brow ridge, plus small ear ellipsoids and a
 * neck cylinder. Head-local space: +Y up, +Z forward, centred at origin.
 */
function buildHead(): BuiltHead {
  // Target head bounds (unit-ish; head height ~1.6).
  const yTop = 0.85;
  const yBot = -0.75;
  const H = yTop - yBot;
  const xMax = 0.62;                 // half-width of head at widest
  const yJaw = yTop - H * 0.78;
  const yChin = yTop - H * 0.90;
  const yBrow = yTop - H * 0.40;
  const zFront = xMax * 0.9;
  const zBack = -xMax * 1.05;

  /* ---------- 1. skull ellipsoid with facial features ---------- */
  const skull = new THREE.SphereGeometry(1, 56, 40);
  {
    const pos = skull.attributes.position;
    const rx = xMax;
    const ryTop = yTop;
    const ryBot = Math.abs(yJaw) * 1.05;
    const rzFront = xMax * 0.9;
    const rzBack = xMax * 1.05;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ry = y >= 0 ? ryTop : ryBot;
      const rz = z >= 0 ? rzFront : rzBack;
      let px = x * rx;
      let py = y * ry;
      let pz = z * rz;

      // Flatten the front plane slightly to read as a face rather than a ball.
      if (pz > 0) {
        const front = pz / rzFront; // 0..1
        pz -= front * front * xMax * 0.18;
      }

      // Nose bump: small forward push in a narrow central mask around nose Y.
      const yNose = yTop - H * 0.55;
      const dyN = (py - yNose) / (H * 0.10);
      const dxN = px / (xMax * 0.10);
      const noseMask = Math.exp(-(dxN * dxN + dyN * dyN));
      if (pz > 0) pz += noseMask * xMax * 0.22;

      // Brow ridge: subtle horizontal ridge just above eyes.
      const dyB = (py - yBrow) / (H * 0.05);
      const browMask = Math.exp(-dyB * dyB) * Math.max(0, 1 - Math.abs(px) / (xMax * 0.55));
      if (pz > 0) pz += browMask * xMax * 0.05;

      // Chin taper: pull the very bottom-front slightly forward and inward.
      if (py < yJaw && pz > 0) {
        const chinT = (yJaw - py) / (yJaw - yBot);
        pz -= chinT * chinT * xMax * 0.05;
        px *= 1 - chinT * 0.15;
      }

      pos.setXYZ(i, px, py, pz);
    }
    pos.needsUpdate = true;
  }
  skull.computeVertexNormals();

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
  const parts = [skull, earL, earR, neck].map((g) => {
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

  const buckets: Record<HeadRegionId, number[]> = {
    forehead: [], left_temple: [], right_temple: [], left_jaw: [], right_jaw: [],
    left_neck: [], right_neck: [], crown: [], back_head: [],
  };

  // Anatomical thresholds against the actual composite mesh bounds.
  const yTop = b.yTop;
  const H = yTop - b.yBot;
  const W = b.xMax;
  const yHairline = yTop - H * 0.18;
  const yBrow     = yTop - H * 0.40;
  const yEyeLine  = yTop - H * 0.46;
  const yMouth    = yTop - H * 0.68;
  const yJawTop   = yTop - H * 0.78;
  const yChin     = yTop - H * 0.90;
  const xTempleIn = W * 0.45;
  const xEarMin   = W * 0.78;
  const xEarMax   = W * 0.98;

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

    // 1. Neck — below chin, side-facing (skip underside of jaw).
    if (cy < yChin && nUp < 0.2) {
      (isLeft ? buckets.left_neck : buckets.right_neck).push(t);
      continue;
    }

    // 2. Crown — top scalp cap, normal points up.
    if (cy >= yHairline && nUp > 0.35) {
      buckets.crown.push(t);
      continue;
    }

    // 3. Back of head — occiput. Excludes neck (already handled) and crown.
    if (cz < -W * 0.10 && cy >= yChin) {
      buckets.back_head.push(t);
      continue;
    }

    // 4. Ears — excluded from all regions.
    if (ax >= xEarMin && ax <= xEarMax && cy >= yMouth && cy <= yEyeLine && nSide > 0.6) {
      continue;
    }

    // 5. Temples — between eye line and hairline, side-facing, outside central face.
    if (cy >= yEyeLine && cy < yHairline && ax >= xTempleIn && nSide > 0.45) {
      (isLeft ? buckets.left_temple : buckets.right_temple).push(t);
      continue;
    }

    // 6. Forehead — front-facing band above brow, below hairline, near face plane.
    if (
      cy >= yBrow && cy < yHairline &&
      cz > 0 && nFront > 0.55 &&
      ax < xTempleIn && cz < W * 0.55
    ) {
      buckets.forehead.push(t);
      continue;
    }

    // 7. Jaw — lower lateral face along the jawbone. Excludes chin / lips centre.
    if (
      cy >= yChin && cy < yJawTop &&
      cz > -W * 0.05 && nFront > 0.35 &&
      ax >= W * 0.15
    ) {
      (isLeft ? buckets.left_jaw : buckets.right_jaw).push(t);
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