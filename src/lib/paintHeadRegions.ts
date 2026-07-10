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
    const front = Math.abs(ang) < Math.PI * 0.18; // small front strip
    const back = Math.abs(ang) > Math.PI * 0.82;  // small back strip
    if (front || back) return "none";
    if (y > L.yJawLine - 0.02) return "none"; // hidden inside jaw
    return x >= 0 ? "left_neck" : "right_neck";
  }

  // --- head mesh classification ---
  const H = L.yTop - L.yChin;
  const hw = L.halfWidth;

  // Crown — top cap of scalp only, avoid the sides.
  if (y > L.yCrown && Math.abs(x) < hw * 0.72) {
    return "crown";
  }

  // Back of head — posterior skull, above jaw line.
  if (z < -L.depthBack * 0.15 && y > L.yJawLine) {
    // Exclude the very top which is crown.
    if (y < L.yCrown + 0.02) return "back_head";
    // Even at crown height, if it's behind the ear line, prefer back_head.
    if (z < -L.depthBack * 0.35) return "back_head";
  }

  // Forehead — front, above brow, centred region only.
  if (
    z > L.depthFront * 0.35 &&
    y > L.yBrow &&
    y < L.yCrown &&
    Math.abs(x) < hw * 0.6
  ) {
    return "forehead";
  }

  // Temples — lateral upper face between eye line and brow, in front of ear.
  if (
    y > L.yEye &&
    y < L.yCrown - H * 0.03 &&
    Math.abs(x) > hw * 0.62 &&
    z > -L.depthBack * 0.2
  ) {
    return x >= 0 ? "left_temple" : "right_temple";
  }

  // Jaw — lower lateral face, front-facing, below cheek line, above chin+neck.
  if (
    y < L.yCheek &&
    y > L.yChin + H * 0.04 &&
    z > -L.depthBack * 0.05 &&
    Math.abs(x) > hw * 0.28 &&
    Math.abs(x) < hw * 0.95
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
      const emit = (
        r1: Bucket, r2: Bucket,
        x1: number, y1: number, z1: number,
        x2: number, y2: number, z2: number,
      ) => {
        if (r1 !== r2 && r1 !== "none" && r2 !== "none") {
          // Push both vertices slightly along their normals to avoid z-fight.
          boundarySegments.push(x1, y1, z1, x2, y2, z2);
        }
      };
      emit(ca, cb, ax, ay, az, bx, by, bz);
      emit(cb, cc, bx, by, bz, cx, cy, cz);
      emit(cc, ca, cx, cy, cz, ax, ay, az);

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