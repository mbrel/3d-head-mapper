import { useMemo, useRef, useState, useEffect } from "react";
import { Canvas, useFrame, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { HEAD_REGION_IDS, type HeadRegionId } from "@/lib/headRegions";
import {
  buildProceduralHead,
  WOMAN_PROFILE,
  MAN_PROFILE,
  type HeadProfile,
} from "@/lib/proceduralHead";
import { paintHeadRegions } from "@/lib/paintHeadRegions";
import type { HeadModelChoice } from "@/components/HeadModelPicker";

/* ---------- colour tokens ---------- */

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function toThreeColor(css: string): THREE.Color {
  if (typeof document === "undefined") return new THREE.Color("#7aa2ff");
  // Canvas 2D reliably normalises any CSS color (oklch, hsl, named…) into rgb().
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) return new THREE.Color("#eef1f7");
  ctx.fillStyle = "#000";
  ctx.fillStyle = css;
  const normalised = ctx.fillStyle as string; // "#rrggbb" or "rgba(...)"
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  const c = new THREE.Color(r / 255, g / 255, b / 255);
  void normalised;
  return c;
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

/* ---------- region overlay ---------- */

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
      const pulse = 0.5 + 0.5 * Math.sin(t * 1.8);
      matRef.current.color.copy(selectedColor).lerp(glowColor, pulse * 0.5);
      matRef.current.opacity = 0.55 + pulse * 0.18;
    } else {
      matRef.current.color.copy(selectedColor);
      matRef.current.opacity = hovered ? 0.16 : 0.0;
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
  model: HeadModelChoice;
};

function HeadMesh({ selected, onToggle, model }: HeadContentProps) {
  const tokens = useTokens();
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const profile: HeadProfile = model === "woman" ? WOMAN_PROFILE : MAN_PROFILE;

  const built = useMemo(() => buildProceduralHead(profile), [profile]);
  const painted = useMemo(
    () => paintHeadRegions(built.head, built.neck, built.landmarks),
    [built],
  );

  useEffect(() => {
    return () => {
      built.head.dispose();
      built.neck.dispose();
      built.combined.dispose();
      for (const g of Object.values(painted.regions)) g?.dispose();
      painted.boundaryLines?.dispose();
    };
  }, [built, painted]);

  return (
    <group rotation={[0, 0, 0]}>
      {/* Soft sculpt pass — smooth shaded head + neck, no facets */}
      <mesh geometry={built.combined} raycast={() => null} castShadow={false} receiveShadow={false}>
        <meshStandardMaterial
          color={tokens.base}
          roughness={1}
          metalness={0}
          flatShading={false}
        />
      </mesh>
      {/* Delicate boundary lines between regions */}
      {painted.boundaryLines && (
        <lineSegments geometry={painted.boundaryLines} renderOrder={2} raycast={() => null}>
          <lineBasicMaterial
            color={tokens.line}
            transparent
            opacity={0.55}
            depthWrite={false}
          />
        </lineSegments>
      )}
      {/* Selectable regions painted onto the head surface */}
      {HEAD_REGION_IDS.map((id) => {
        const g = painted.regions[id];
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

export function Head3D({ selected, onToggle, model }: HeadContentProps) {
  return (
    <div className="w-full h-full">
      <Canvas camera={{ position: [0, 0.1, 3.4], fov: 30 }} dpr={[1, 2]}>
        <ambientLight intensity={0.85} />
        <directionalLight position={[1.5, 2.2, 2.5]} intensity={0.55} />
        <directionalLight position={[-2, 0.5, -1.5]} intensity={0.15} />
        <HeadMesh selected={selected} onToggle={onToggle} model={model} />
        <OrbitControls
          enablePan={false}
          enableZoom={false}
          minPolarAngle={Math.PI * 0.05}
          maxPolarAngle={Math.PI * 0.95}
          rotateSpeed={0.9}
        />
      </Canvas>
    </div>
  );
}