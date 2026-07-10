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
  regions: Record<HeadRegionId, RegionGeom | null>;
  bounds: { yTop: number; yBot: number; yBrow: number; yJaw: number; yChin: number; xMax: number };
};

type RegionGeom = {
  mesh: THREE.BufferGeometry;
  outline: THREE.BufferGeometry;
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

  /* ---------- 2. use the loaded model as-is (it already contains the
     full head, ears, neck and shoulders). We do NOT add procedural
     geometry on top — that produced a halo/helmet effect. ---------- */
  const parts = [face].map((g) => {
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

  /* ---------- 6. build clean polygonal region patches ---------- */
  const surfaceMesh = new THREE.Mesh(full);
  const regions = buildRegionPatches(surfaceMesh, { yTop, yBot, xMax, zFront, zBack });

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
 * Define each region as a clean quad in an anatomically natural projection
 * plane (front, side, top or back), then project onto the actual head
 * surface as a subdivided grid. The four quad corners define intentional
 * straight or diagonal boundaries — no sawteeth, no spikes from the mesh.
 */
type RegionQuad = {
  id: HeadRegionId;
  pts: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
  normal: THREE.Vector3;
};

function buildRegionPatches(
  surface: THREE.Mesh,
  b: { yTop: number; yBot: number; xMax: number; zFront: number; zBack: number },
): Record<HeadRegionId, RegionGeom | null> {
  const yTop = b.yTop;
  const H = yTop - b.yBot;
  const W = b.xMax;

  const yCrownBot = yTop - H * 0.06;
  const yHairline = yTop - H * 0.12;
  const yBrow     = yTop - H * 0.24;
  const yJawTop   = yTop - H * 0.38;
  const yChin     = yTop - H * 0.55;
  const yNeckTop  = yTop - H * 0.55;
  const yNeckBot  = yTop - H * 0.68;

  const zFrontPlane = W * 1.2;
  const zBackPlane  = -W * 1.2;
  const yAbove = yTop + H * 0.10;
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  const quads: RegionQuad[] = [
    {
      id: "forehead",
      pts: [
        V(-W * 0.28, yBrow,     zFrontPlane),
        V( W * 0.28, yBrow,     zFrontPlane),
        V( W * 0.28, yHairline, zFrontPlane),
        V(-W * 0.28, yHairline, zFrontPlane),
      ],
      normal: V(0, 0, 1),
    },
    {
      id: "crown",
      pts: [
        V(-W * 0.22, yAbove,  W * 0.22),
        V( W * 0.22, yAbove,  W * 0.22),
        V( W * 0.22, yAbove, -W * 0.22),
        V(-W * 0.22, yAbove, -W * 0.22),
      ],
      normal: V(0, 1, 0),
    },
    {
      id: "back_head",
      pts: [
        V( W * 0.26, yJawTop   + H * 0.02, -W * 0.6),
        V(-W * 0.26, yJawTop   + H * 0.02, -W * 0.6),
        V(-W * 0.26, yCrownBot - H * 0.02, -W * 0.6),
        V( W * 0.26, yCrownBot - H * 0.02, -W * 0.6),
      ],
      normal: V(0, 0, -1),
    },
  ];

  for (const side of [1, -1] as const) {
    quads.push({
      id: side === 1 ? "left_temple" : "right_temple",
      pts: [
        V(side * W * 0.85, yBrow,     -W * 0.05),
        V(side * W * 0.85, yBrow,      W * 0.30),
        V(side * W * 0.85, yHairline,  W * 0.22),
        V(side * W * 0.85, yHairline, -W * 0.10),
      ],
      normal: V(side, 0, 0),
    });
  }

  for (const side of [1, -1] as const) {
    quads.push({
      id: side === 1 ? "left_jaw" : "right_jaw",
      pts: [
        V(side * W * 0.22, yJawTop, zFrontPlane),
        V(side * W * 0.62, yJawTop, zFrontPlane),
        V(side * W * 0.50, yChin,   zFrontPlane),
        V(side * W * 0.28, yChin,   zFrontPlane),
      ],
      normal: V(side * 0.35, 0, 1).normalize(),
    });
  }

  for (const side of [1, -1] as const) {
    const xInner = side * W * 0.06;
    const xOuter = side * W * 0.22;
    quads.push({
      id: side === 1 ? "left_neck" : "right_neck",
      pts: [
        V(side === 1 ? xInner : xOuter, yNeckBot, zFrontPlane),
        V(side === 1 ? xOuter : xInner, yNeckBot, zFrontPlane),
        V(side === 1 ? xOuter : xInner, yNeckTop, zFrontPlane),
        V(side === 1 ? xInner : xOuter, yNeckTop, zFrontPlane),
      ],
      normal: V(side * 0.35, 0, 1).normalize(),
    });
  }

  const out: Record<HeadRegionId, RegionGeom | null> = {
    forehead: null, left_temple: null, right_temple: null, left_jaw: null,
    right_jaw: null, left_neck: null, right_neck: null, crown: null, back_head: null,
  };
  for (const q of quads) {
    out[q.id] = quadToSurfacePatch(q, surface);
  }
  return out;
}

function quadToSurfacePatch(
  quad: RegionQuad,
  surface: THREE.Mesh,
): RegionGeom | null {
  const N = 18;
  const [p0, p1, p2, p3] = quad.pts;
  const raycaster = new THREE.Raycaster();
  const invNormal = quad.normal.clone().negate();
  const originOffset = quad.normal.clone().multiplyScalar(3);
  const backOriginOffset = quad.normal.clone().multiplyScalar(-3);
  const grid: (THREE.Vector3 | null)[] = new Array((N + 1) * (N + 1));

  for (let j = 0; j <= N; j++) {
    const v = j / N;
    const left  = new THREE.Vector3().lerpVectors(p0, p3, v);
    const right = new THREE.Vector3().lerpVectors(p1, p2, v);
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const planar = new THREE.Vector3().lerpVectors(left, right, u);
      // Two-sided raycast: pick nearest hit facing the ray origin so we
      // never tunnel through to the far side of the head mesh.
      raycaster.set(planar.clone().add(originOffset), invNormal);
      const hitsFront = raycaster.intersectObject(surface, false);
      raycaster.set(planar.clone().add(backOriginOffset), quad.normal);
      const hitsBack = raycaster.intersectObject(surface, false);
      const pickFront = hitsFront.find((h) => !h.face || h.face.normal.dot(quad.normal) > 0);
      const pickBack  = hitsBack.find((h)  => !h.face || h.face.normal.dot(quad.normal) > 0);
      let chosen: THREE.Intersection | null = null;
      if (pickFront && pickBack) {
        chosen = pickFront.distance <= pickBack.distance ? pickFront : pickBack;
      } else {
        chosen = pickFront ?? pickBack ?? null;
      }
      if (!chosen) {
        grid[j * (N + 1) + i] = null;
        continue;
      }
      const point = chosen.point.clone();
      if (chosen.face) point.addScaledVector(chosen.face.normal, 0.006);
      else point.addScaledVector(quad.normal, 0.006);
      grid[j * (N + 1) + i] = point;
    }
  }

  const positions: number[] = [];
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = grid[j * (N + 1) + i];
      const b = grid[j * (N + 1) + i + 1];
      const c = grid[(j + 1) * (N + 1) + i];
      const d = grid[(j + 1) * (N + 1) + i + 1];
      if (a && b && d) positions.push(a.x, a.y, a.z, b.x, b.y, b.z, d.x, d.y, d.z);
      if (a && d && c) positions.push(a.x, a.y, a.z, d.x, d.y, d.z, c.x, c.y, c.z);
    }
  }

  if (positions.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
  g.computeVertexNormals();

  // Build perimeter outline from the uv-boundary grid points only
  // (top row j=0, right col i=N, bottom row j=N reversed, left col i=0
  // reversed). Only consecutive pairs where both endpoints projected
  // successfully become line segments — no internal crease edges.
  const boundary: Array<THREE.Vector3 | null> = [];
  for (let i = 0; i <= N; i++) boundary.push(grid[0 * (N + 1) + i]);
  for (let j = 1; j <= N; j++) boundary.push(grid[j * (N + 1) + N]);
  for (let i = N - 1; i >= 0; i--) boundary.push(grid[N * (N + 1) + i]);
  for (let j = N - 1; j >= 1; j--) boundary.push(grid[j * (N + 1) + 0]);
  const linePos: number[] = [];
  for (let k = 0; k < boundary.length; k++) {
    const a = boundary[k];
    const bb = boundary[(k + 1) % boundary.length];
    if (!a || !bb) continue;
    linePos.push(a.x, a.y, a.z, bb.x, bb.y, bb.z);
  }
  const outline = new THREE.BufferGeometry();
  outline.setAttribute("position", new THREE.BufferAttribute(new Float32Array(linePos), 3));
  return { mesh: g, outline };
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
  lineColor: THREE.Color;
};

function RegionMesh({ id, geometry, selected, onToggle, selectedColor, glowColor, lineColor }: RegionMeshProps) {
  const matRef = useRef<THREE.MeshBasicMaterial>(null);
  const lineMatRef = useRef<THREE.LineBasicMaterial>(null);
  const [hovered, setHovered] = useState(false);

  const outline = useMemo(
    () => new THREE.EdgesGeometry(geometry, 30),
    [geometry],
  );
  useEffect(() => () => outline.dispose(), [outline]);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (matRef.current) {
      if (selected) {
        const pulse = 0.5 + 0.5 * Math.sin(t * 2.2);
        matRef.current.color.copy(selectedColor).lerp(glowColor, pulse * 0.55);
        matRef.current.opacity = 0.55 + pulse * 0.2;
      } else {
        matRef.current.color.copy(selectedColor);
        matRef.current.opacity = hovered ? 0.18 : 0.0;
      }
    }
    if (lineMatRef.current) {
      if (selected || hovered) {
        lineMatRef.current.color.copy(selectedColor);
        lineMatRef.current.opacity = 0.9;
      } else {
        lineMatRef.current.color.copy(lineColor);
        lineMatRef.current.opacity = 0.4;
      }
    }
  });

  return (
    <group>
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
      <lineSegments geometry={outline} renderOrder={3} raycast={() => null}>
        <lineBasicMaterial
          ref={lineMatRef}
          transparent
          opacity={0.4}
          depthWrite={false}
        />
      </lineSegments>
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
          minPolarAngle={Math.PI * 0.1}
          maxPolarAngle={Math.PI * 0.9}
          rotateSpeed={0.9}
        />
      </Canvas>
    </div>
  );
}