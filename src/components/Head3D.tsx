import { useMemo, useRef, useState, useEffect, Suspense } from "react";
import { Canvas, useLoader, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import headUrl from "@/assets/head.glb?url";
import { HEAD_REGION_IDS, type HeadRegionId } from "@/lib/headRegions";

/* ---------- fixed colours (per spec) ---------- */

const HOVER_COLOR = new THREE.Color("#DCE8FE");
const SELECTED_COLOR = new THREE.Color("#4F86F7");
const HEAD_FILL = new THREE.Color("#FFFFFF");

/* ---------- build the full head geometry ---------- */

type BuiltHead = {
  full: THREE.BufferGeometry;                       // whole head+neck silhouette
  regions: Record<HeadRegionId, THREE.BufferGeometry | null>;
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

  /* ---------- 6. paint region submeshes (with soft-alpha border ring) ---------- */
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
  const yCrownBot = yTop - H * 0.06;   // top cap of the loaded head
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
      nSide > 0.5 &&
      cy >= yBrow - H * 0.02 && cy <= yHairline &&
      ax >= xTempleIn && ax <= xEarMin &&
      cz >= -W * 0.05 && cz <= W * 0.4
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

  // Build a global key -> triangle-index map so we can grow each region by
  // one triangle ring and compute a smooth per-vertex alpha falloff.
  const q = 1e4;
  const keyOf = (x: number, y: number, z: number) =>
    `${Math.round(x * q)},${Math.round(y * q)},${Math.round(z * q)}`;
  const triKeys: [string, string, string][] = new Array(triCount);
  const keyToTris = new Map<string, number[]>();
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 9;
    const k0 = keyOf(pos[i0],     pos[i0 + 1], pos[i0 + 2]);
    const k1 = keyOf(pos[i0 + 3], pos[i0 + 4], pos[i0 + 5]);
    const k2 = keyOf(pos[i0 + 6], pos[i0 + 7], pos[i0 + 8]);
    triKeys[t] = [k0, k1, k2];
    for (const k of [k0, k1, k2]) {
      const list = keyToTris.get(k);
      if (list) list.push(t);
      else keyToTris.set(k, [t]);
    }
  }

  const out: Record<HeadRegionId, THREE.BufferGeometry | null> = {
    forehead: null, left_temple: null, right_temple: null, left_jaw: null,
    right_jaw: null, left_neck: null, right_neck: null, crown: null, back_head: null,
  };
  for (const id of HEAD_REGION_IDS) {
    const coreTris = buckets[id];
    if (coreTris.length === 0) continue;
    const coreSet = new Set(coreTris);

    // Add a one-ring of border triangles so the visible perimeter sits
    // inside triangles, not along their edges.
    const patchSet = new Set<number>(coreSet);
    for (const t of coreTris) {
      const [k0, k1, k2] = triKeys[t];
      for (const k of [k0, k1, k2]) {
        const list = keyToTris.get(k);
        if (!list) continue;
        for (const nt of list) patchSet.add(nt);
      }
    }

    // Per-vertex-key alpha: fraction of adjacent patch triangles that are
    // in the core anatomical set. Interior => 1, pure border => 0.
    const keyCore = new Map<string, number>();
    const keyTotal = new Map<string, number>();
    for (const t of patchSet) {
      const inCore = coreSet.has(t);
      const [k0, k1, k2] = triKeys[t];
      for (const k of [k0, k1, k2]) {
        keyTotal.set(k, (keyTotal.get(k) ?? 0) + 1);
        if (inCore) keyCore.set(k, (keyCore.get(k) ?? 0) + 1);
      }
    }
    const alpha = new Map<string, number>();
    for (const [k, tot] of keyTotal) {
      alpha.set(k, (keyCore.get(k) ?? 0) / tot);
    }

    // Laplacian smoothing (2 passes) over patch-internal key adjacency,
    // so the alpha falloff follows a smooth contour rather than the raw
    // mesh edges. Border keys (alpha 0) act as an anchor.
    const neighbors = new Map<string, Set<string>>();
    const addN = (a: string, b: string) => {
      let s = neighbors.get(a);
      if (!s) { s = new Set(); neighbors.set(a, s); }
      s.add(b);
    };
    for (const t of patchSet) {
      const [k0, k1, k2] = triKeys[t];
      addN(k0, k1); addN(k1, k0);
      addN(k1, k2); addN(k2, k1);
      addN(k2, k0); addN(k0, k2);
    }
    for (let pass = 0; pass < 2; pass++) {
      const next = new Map<string, number>();
      for (const [k, a] of alpha) {
        const ns = neighbors.get(k);
        if (!ns || ns.size === 0) { next.set(k, a); continue; }
        let sum = 0;
        for (const n of ns) sum += alpha.get(n) ?? 0;
        const avg = sum / ns.size;
        // Preserve pure-border zeros so the fade actually reaches transparent.
        next.set(k, a === 0 ? 0 : a * 0.5 + avg * 0.5);
      }
      for (const [k, v] of next) alpha.set(k, v);
    }

    // Emit non-indexed geometry with an aRegion attribute per corner.
    const patchTris = [...patchSet];
    const N = patchTris.length;
    const positions = new Float32Array(N * 9);
    const normals = new Float32Array(N * 9);
    const aRegion = new Float32Array(N * 3);
    for (let k = 0; k < N; k++) {
      const src = patchTris[k] * 9;
      for (let j = 0; j < 9; j++) {
        positions[k * 9 + j] = pos[src + j];
        normals[k * 9 + j] = nrm[src + j];
      }
      const keys = triKeys[patchTris[k]];
      aRegion[k * 3    ] = alpha.get(keys[0]) ?? 0;
      aRegion[k * 3 + 1] = alpha.get(keys[1]) ?? 0;
      aRegion[k * 3 + 2] = alpha.get(keys[2]) ?? 0;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    g.setAttribute("aRegion", new THREE.BufferAttribute(aRegion, 1));
    out[id] = g;
  }
  return out;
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

/* ---------- region material: soft-edge shader ---------- */

const REGION_VERT = /* glsl */ `
  attribute float aRegion;
  varying float vRegion;
  void main() {
    vRegion = aRegion;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const REGION_FRAG = /* glsl */ `
  precision mediump float;
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vRegion;
  void main() {
    float a = smoothstep(0.18, 0.62, vRegion) * uOpacity;
    if (a <= 0.001) discard;
    gl_FragColor = vec4(uColor, a);
  }
`;

type RegionMeshProps = {
  id: HeadRegionId;
  geometry: THREE.BufferGeometry;
  selected: boolean;
  onToggle: (id: HeadRegionId) => void;
};

function RegionMesh({ id, geometry, selected, onToggle }: RegionMeshProps) {
  const [hovered, setHovered] = useState(false);

  const material = useMemo(() => {
    return new THREE.ShaderMaterial({
      vertexShader: REGION_VERT,
      fragmentShader: REGION_FRAG,
      uniforms: {
        uColor: { value: new THREE.Color("#DCE8FE") },
        uOpacity: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
  }, []);

  useEffect(() => {
    const color = selected ? SELECTED_COLOR : HOVER_COLOR;
    (material.uniforms.uColor.value as THREE.Color).copy(color);
    material.uniforms.uOpacity.value = selected || hovered ? 1 : 0;
    material.needsUpdate = false;
  }, [material, selected, hovered]);

  useEffect(() => () => material.dispose(), [material]);

  return (
    <mesh
      geometry={geometry}
      material={material}
      renderOrder={3}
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
    />
  );
}

type HeadContentProps = {
  selected: HeadRegionId[];
  onToggle: (id: HeadRegionId) => void;
};

function HeadMesh({ selected, onToggle }: HeadContentProps) {
  const built = useHeadGeometry();
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  useEffect(() => {
    return () => {
      if (built) {
        built.full.dispose();
        for (const g of Object.values(built.regions)) g?.dispose();
      }
    };
  }, [built]);

  if (!built) return null;

  return (
    <group rotation={[0, 0, 0]}>
      {/* Silhouette fill — occludes far-side region patches so back-facing
          selections don't bleed through, and gives the head a solid white
          form on the white background. */}
      <mesh geometry={built.full} raycast={() => null} renderOrder={1}>
        <meshBasicMaterial color={HEAD_FILL} />
      </mesh>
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
    <div className="w-full h-full" style={{ background: "#FFFFFF" }}>
      <Canvas
        camera={{ position: [0, 0.05, 3.2], fov: 32 }}
        dpr={[1, 2]}
        gl={{ alpha: true, antialias: true }}
        style={{ background: "#FFFFFF" }}
      >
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