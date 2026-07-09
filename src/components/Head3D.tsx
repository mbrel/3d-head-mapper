import { useMemo, useRef, useState, useCallback } from "react";
import { Canvas, useFrame, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import {
  HEAD_REGION_IDS,
  HEAD_SCALE,
  HEAD_RADIUS,
  NECK_RADIUS,
  NECK_HEIGHT,
  NECK_CENTER_Y,
  REGION_PATCHES,
  type HeadRegionId,
} from "@/lib/headRegions";

type CssColor = string;

function cssVar(name: string, fallback: string): CssColor {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function useTokens() {
  return useMemo(
    () => ({
      line: cssVar("--head-line", "oklch(0.72 0.03 255)"),
      lineStrong: cssVar("--head-line-strong", "oklch(0.55 0.04 255)"),
      selected: cssVar("--head-selected", "oklch(0.66 0.19 258)"),
      glow: cssVar("--head-selected-glow", "oklch(0.78 0.16 258)"),
      bg: cssVar("--background", "oklch(0.985 0.006 250)"),
    }),
    [],
  );
}

/** Convert oklch/oklab/hex/rgb CSS color to THREE.Color via the DOM. */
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

/* ─────────────────────────  wireframe scaffolding  ───────────────────── */

function HeadWire({ color }: { color: string }) {
  const c = useMemo(() => toThreeColor(color), [color]);
  // Latitude + longitude rings that form the "sculptural line drawing" head.
  const rings = useMemo(() => {
    const lines: THREE.BufferGeometry[] = [];
    const [sx, sy, sz] = HEAD_SCALE;
    // Longitudes
    const LONG_COUNT = 14;
    for (let i = 0; i < LONG_COUNT; i++) {
      const phi = (i / LONG_COUNT) * Math.PI * 2;
      const pts: THREE.Vector3[] = [];
      const SEG = 64;
      for (let j = 0; j <= SEG; j++) {
        const theta = (j / SEG) * Math.PI;
        const x = Math.sin(theta) * Math.sin(phi) * sx * HEAD_RADIUS;
        const y = Math.cos(theta) * sy * HEAD_RADIUS;
        const z = Math.sin(theta) * Math.cos(phi) * sz * HEAD_RADIUS;
        pts.push(new THREE.Vector3(x, y, z));
      }
      lines.push(new THREE.BufferGeometry().setFromPoints(pts));
    }
    // Latitudes
    const LAT_COUNT = 9;
    for (let i = 1; i < LAT_COUNT; i++) {
      const theta = (i / LAT_COUNT) * Math.PI;
      const pts: THREE.Vector3[] = [];
      const SEG = 96;
      for (let j = 0; j <= SEG; j++) {
        const phi = (j / SEG) * Math.PI * 2;
        const x = Math.sin(theta) * Math.sin(phi) * sx * HEAD_RADIUS;
        const y = Math.cos(theta) * sy * HEAD_RADIUS;
        const z = Math.sin(theta) * Math.cos(phi) * sz * HEAD_RADIUS;
        pts.push(new THREE.Vector3(x, y, z));
      }
      lines.push(new THREE.BufferGeometry().setFromPoints(pts));
    }
    return lines;
  }, []);

  return (
    <group>
      {rings.map((g, i) => (
        <line key={i}>
          <primitive object={g} attach="geometry" />
          <lineBasicMaterial color={c} transparent opacity={0.35} />
        </line>
      ))}
    </group>
  );
}

function NeckWire({ color }: { color: string }) {
  const c = useMemo(() => toThreeColor(color), [color]);
  const rings = useMemo(() => {
    const lines: THREE.BufferGeometry[] = [];
    // Verticals
    const V = 12;
    for (let i = 0; i < V; i++) {
      const phi = (i / V) * Math.PI * 2;
      const x = Math.sin(phi) * NECK_RADIUS;
      const z = Math.cos(phi) * NECK_RADIUS;
      const yTop = NECK_CENTER_Y + NECK_HEIGHT / 2;
      const yBot = NECK_CENTER_Y - NECK_HEIGHT / 2;
      lines.push(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(x, yTop, z),
          new THREE.Vector3(x, yBot, z),
        ]),
      );
    }
    // Horizontals
    const H = 4;
    for (let i = 0; i <= H; i++) {
      const y = NECK_CENTER_Y - NECK_HEIGHT / 2 + (i / H) * NECK_HEIGHT;
      const pts: THREE.Vector3[] = [];
      const SEG = 64;
      for (let j = 0; j <= SEG; j++) {
        const phi = (j / SEG) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.sin(phi) * NECK_RADIUS, y, Math.cos(phi) * NECK_RADIUS));
      }
      lines.push(new THREE.BufferGeometry().setFromPoints(pts));
    }
    return lines;
  }, []);
  return (
    <group>
      {rings.map((g, i) => (
        <line key={i}>
          <primitive object={g} attach="geometry" />
          <lineBasicMaterial color={c} transparent opacity={0.3} />
        </line>
      ))}
    </group>
  );
}

/* ─────────────────────────  region patches  ───────────────────── */

type RegionMeshProps = {
  id: HeadRegionId;
  selected: boolean;
  onToggle: (id: HeadRegionId) => void;
  baseColor: string;
  selectedColor: string;
  glowColor: string;
};

function HeadRegionMesh({ id, selected, onToggle, baseColor, selectedColor, glowColor }: RegionMeshProps) {
  const patch = REGION_PATCHES[id];
  const [hovered, setHovered] = useState(false);
  const matRef = useRef<THREE.MeshBasicMaterial>(null);

  const geom = useMemo(() => {
    if (patch.kind === "head") {
      // SphereGeometry patch, then scaled to ellipsoid.
      const g = new THREE.SphereGeometry(
        HEAD_RADIUS * 1.005,
        48,
        32,
        patch.phiStart,
        patch.phiLength,
        patch.thetaStart,
        patch.thetaLength,
      );
      g.scale(HEAD_SCALE[0], HEAD_SCALE[1], HEAD_SCALE[2]);
      return g;
    }
    // Neck patch: open cylinder segment
    const g = new THREE.CylinderGeometry(
      NECK_RADIUS * 1.01,
      NECK_RADIUS * 1.01,
      NECK_HEIGHT,
      48,
      1,
      true,
      patch.phiStart,
      patch.phiLength,
    );
    g.translate(0, NECK_CENTER_Y, 0);
    return g;
  }, [patch]);

  const baseC = useMemo(() => toThreeColor(baseColor), [baseColor]);
  const selC = useMemo(() => toThreeColor(selectedColor), [selectedColor]);
  const glowC = useMemo(() => toThreeColor(glowColor), [glowColor]);

  useFrame(({ clock }) => {
    if (!matRef.current) return;
    const t = clock.getElapsedTime();
    if (selected) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 2.2);
      matRef.current.color.copy(selC).lerp(glowC, pulse * 0.5);
      matRef.current.opacity = 0.55 + pulse * 0.2;
    } else {
      matRef.current.color.copy(baseC);
      matRef.current.opacity = hovered ? 0.18 : 0.0;
    }
  });

  const handleClick = useCallback(
    (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation();
      onToggle(id);
    },
    [id, onToggle],
  );

  return (
    <mesh
      geometry={geom}
      onPointerOver={(e) => {
        e.stopPropagation();
        setHovered(true);
        document.body.style.cursor = "pointer";
      }}
      onPointerOut={() => {
        setHovered(false);
        document.body.style.cursor = "";
      }}
      onClick={handleClick}
    >
      <meshBasicMaterial
        ref={matRef}
        transparent
        opacity={0}
        side={THREE.DoubleSide}
        depthWrite={false}
      />
    </mesh>
  );
}

/* ─────────────────────────  scene  ───────────────────── */

type Head3DProps = {
  selected: HeadRegionId[];
  onToggle: (id: HeadRegionId) => void;
};

function Scene({ selected, onToggle }: Head3DProps) {
  const tokens = useTokens();
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  return (
    <>
      <ambientLight intensity={0.8} />
      <HeadWire color={tokens.line} />
      <NeckWire color={tokens.line} />
      {HEAD_REGION_IDS.map((id) => (
        <HeadRegionMesh
          key={id}
          id={id}
          selected={selectedSet.has(id)}
          onToggle={onToggle}
          baseColor={tokens.lineStrong}
          selectedColor={tokens.selected}
          glowColor={tokens.glow}
        />
      ))}
      <OrbitControls
        enablePan={false}
        enableZoom={false}
        minPolarAngle={Math.PI * 0.15}
        maxPolarAngle={Math.PI * 0.85}
        rotateSpeed={0.9}
      />
    </>
  );
}

export function Head3D({ selected, onToggle }: Head3DProps) {
  return (
    <div className="w-full h-full">
      <Canvas camera={{ position: [0, 0.1, 3.6], fov: 40 }} dpr={[1, 2]}>
        <Scene selected={selected} onToggle={onToggle} />
      </Canvas>
    </div>
  );
}