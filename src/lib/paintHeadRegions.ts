import * as THREE from "three";
import { HEAD_REGION_IDS, type HeadRegionId } from "@/lib/headRegions";
import type { HeadLandmarks } from "@/lib/proceduralHead";

export type PaintedRegions = {
  regions: Record<HeadRegionId, THREE.BufferGeometry | null>;
  boundaryLines: THREE.BufferGeometry | null;
};

type Bucket = HeadRegionId | "none";

/**
 * Classify a single vertex position in head-local space into a region
 * (or "none" for face/ears/eyes/nose/mouth centreline — visible but not
 * selectable). Rules follow anatomy landmarks, not fixed numbers.
 *
 * @param source "head" for the skull mesh, "neck" for the neck cylinder.
 */
function classify(
  x: number,
  y: number,
  z: number,
  L: HeadLandmarks,
  source: "head" | "neck",
): Bucket {
  if (source === "neck") {
    // Split the neck cylinder into left/right, exclude the very
    // front (throat) and very back (nape) centrelines.
    const ang = Math.atan2(z, x); // -PI..PI
    const front = Math.abs(ang) < Math.PI * 0.22;
    const back = Math.abs(ang) > Math.PI * 0.78;
    if (front || back) return "none";
    if (y > L.yJawLine - 0.02) return "none"; // hidden inside jaw
    return x >= 0 ? "left_neck" : "right_neck";
  }

  // --- head mesh classification ---
  const H = L.yTop - L.yChin;
  const hw = L.halfWidth;

  // Crown — top cap of scalp only.
  if (y > L.yCrown && Math.abs(x) < hw * 0.78 && z > -L.depthBack * 0.55) {
    return "crown";
  }

  // Back of head — posterior skull, above jaw line.
  if (z < -L.depthBack * 0.1 && y > L.yJawLine && y < L.yTop - 0.02) {
    if (y < L.yCrown - 0.01 || z < -L.depthBack * 0.4) return "back_head";
  }

  // Forehead — strictly above the brow, front-facing, centred; excludes hair sides.
  if (
    z > L.depthFront * 0.45 &&
    y > L.yBrow &&
    y < L.yCrown - 0.01 &&
    Math.abs(x) < hw * 0.5
  ) {
    return "forehead";
  }

  // Temples — lateral upper face between eye line and brow, in front of ear.
  if (
    y > L.yEye - H * 0.02 &&
    y < L.yBrow + H * 0.06 &&
    Math.abs(x) > hw * 0.55 &&
    z > -L.depthBack * 0.1 &&
    z < L.depthFront * 0.65
  ) {
    return x >= 0 ? "left_temple" : "right_temple";
  }

  // Jaw — lower lateral face, front-facing, below cheek line, above chin.
  if (
    y < L.yCheek - H * 0.02 &&
    y > L.yChin + H * 0.08 &&
    z > 0 &&
    Math.abs(x) > hw * 0.35 &&
    Math.abs(x) < hw * 0.88
  ) {
    return x >= 0 ? "left_jaw" : "right_jaw";
  }

  return "none";
}

/**
 * Assign each triangle of `head` and `neck` to one region (or "none")
 * based on the region its centroid belongs to. Then drop triangles whose
 * three vertices don't all classify to the same region — this leaves a
 * naturally curved gap between neighbouring regions along the surface.
 */
export function paintHeadRegions(
  head: THREE.BufferGeometry,
  neck: THREE.BufferGeometry,
  landmarks: HeadLandmarks,
): PaintedRegions {
  const buckets: Record<HeadRegionId, number[][]> = {
    forehead: [], left_temple: [], right_temple: [], left_jaw: [], right_jaw: [],
    left_neck: [], right_neck: [], crown: [], back_head: [],
  };

  const boundarySegments: number[] = [];

  const collect = (geom: THREE.BufferGeometry, source: "head" | "neck") => {
    const nonIdx = geom.index ? geom.toNonIndexed() : geom;
    const p = nonIdx.attributes.position.array as Float32Array;
    const n = nonIdx.attributes.normal.array as Float32Array;
    const triCount = p.length / 9;

    for (let t = 0; t < triCount; t++) {
      const i = t * 9;
      const ax = p[i], ay = p[i + 1], az = p[i + 2];
      const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
      const cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];

      const ca = classify(ax, ay, az, landmarks, source);
      const cb = classify(bx, by, bz, landmarks, source);
      const cc = classify(cx, cy, cz, landmarks, source);

      // Boundary edge sampling — where a triangle straddles two named
      // regions, remember the shared edge for the delicate contour lines.
      // No explicit boundary lines — the gap left by dropping mixed triangles
      // is enough to read as a soft separation, and drawn segments were reading
      // as a technical wireframe.
      void ca; void cb; void cc;

      if (ca === "none" || ca !== cb || cb !== cc) continue;

      const positions = [
        ax, ay, az, bx, by, bz, cx, cy, cz,
        n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5], n[i + 6], n[i + 7], n[i + 8],
      ];
      buckets[ca as HeadRegionId].push(positions);
    }
  };

  collect(head, "head");
  collect(neck, "neck");

  const regions: Record<HeadRegionId, THREE.BufferGeometry | null> = {
    forehead: null, left_temple: null, right_temple: null, left_jaw: null,
    right_jaw: null, left_neck: null, right_neck: null, crown: null, back_head: null,
  };

  for (const id of HEAD_REGION_IDS) {
    const tris = buckets[id];
    if (tris.length === 0) continue;
    const positions = new Float32Array(tris.length * 9);
    const normals = new Float32Array(tris.length * 9);
    for (let k = 0; k < tris.length; k++) {
      const t = tris[k];
      for (let j = 0; j < 9; j++) positions[k * 9 + j] = t[j];
      for (let j = 0; j < 9; j++) normals[k * 9 + j] = t[9 + j];
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    regions[id] = g;
  }

  let boundaryLines: THREE.BufferGeometry | null = null;
  if (boundarySegments.length > 0) {
    const arr = new Float32Array(boundarySegments);
    boundaryLines = new THREE.BufferGeometry();
    boundaryLines.setAttribute("position", new THREE.BufferAttribute(arr, 3));
  }

  return { regions, boundaryLines };
}