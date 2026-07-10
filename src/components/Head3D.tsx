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

/**
 * Palette values are mirrored from the same oklch tokens defined in
 * src/styles.css (--surface, --head-line, --head-selected, --head-selected-glow).
 * They're hardcoded here as sRGB hex because Three's WebGL pipeline can't
 * consume oklch strings directly, and the browser's canvas/CSS bridge for
 * oklch is inconsistent across engines.
 */
const PALETTE = {
  base: "#f0f3f9",         // --surface (a touch lighter for airiness)
  line: "#b8c2d6",         // --head-line
  lineStrong: "#8290ab",   // --head-line-strong
  selected: "#5e83f3",     // --head-selected
  glow: "#8fa9f7",         // --head-selected-glow
} as const;

function useTokens() {
  return useMemo(
    () => ({
      line: new THREE.Color(PALETTE.line),
      lineStrong: new THREE.Color(PALETTE.lineStrong),
      base: new THREE.Color(PALETTE.base),
      selected: new THREE.Color(PALETTE.selected),
      glow: new THREE.Color(PALETTE.glow),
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
  const headEdges = useMemo(
    () => new THREE.EdgesGeometry(built.combined, 18),
    [built],
  );
  const painted = useMemo(
    () => paintHeadRegions(built.head, built.neck, built.landmarks),
    [built],
  );

  useEffect(() => {
    return () => {
      built.head.dispose();
      built.neck.dispose();
      built.combined.dispose();
      headEdges.dispose();
      for (const g of Object.values(painted.regions)) g?.dispose();
      painted.boundaryLines?.dispose();
    };
  }, [built, headEdges, painted]);

  return (
    <group rotation={[0, 0, 0]}>
      {/* Soft base wash — barely-there silhouette */}
      <mesh geometry={built.combined} raycast={() => null} castShadow={false} receiveShadow={false}>
        <meshBasicMaterial
          color={tokens.base}
          transparent
          opacity={0.12}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      {/* Delicate line drawing of the head silhouette */}
      <lineSegments geometry={headEdges} renderOrder={1} raycast={() => null}>
        <lineBasicMaterial
          color={tokens.line}
          transparent
          opacity={0.55}
          depthWrite={false}
        />
      </lineSegments>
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
      <Canvas camera={{ position: [0, 0.1, 3.6], fov: 28 }} dpr={[1, 2]}>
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