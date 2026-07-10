import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * Proportions for a stylised head + neck built by deforming a unit sphere.
 * Everything is normalised so the head sits centred at the origin,
 * +Y up, +Z forward. Woman/Man differ only in these numbers.
 */
export type HeadProfile = {
  /** Overall width (x radius) as a fraction of the sphere. */
  width: number;
  /** Head height. */
  height: number;
  /** Front-of-face depth (z > 0). */
  depthFront: number;
  /** Back-of-head depth (z < 0). Slightly deeper than the face. */
  depthBack: number;
  /** How much the lower face tapers toward the chin. 0 = no taper, 1 = pointy. */
  jawTaper: number;
  /** Forward push of the forehead / brow ridge. */
  browProject: number;
  /** Length of the neck below the jaw. */
  neckLength: number;
  /** Neck radius as fraction of head width. */
  neckRadius: number;
  /** Vertical position of the jaw line inside the head (0=chin bottom, 1=top). */
  jawLine: number;
};

export const WOMAN_PROFILE: HeadProfile = {
  width: 0.78,
  height: 1.02,
  depthFront: 0.82,
  depthBack: 0.94,
  jawTaper: 0.42,
  browProject: 0.03,
  neckLength: 0.42,
  neckRadius: 0.44,
  jawLine: 0.22,
};

export const MAN_PROFILE: HeadProfile = {
  width: 0.86,
  height: 1.02,
  depthFront: 0.86,
  depthBack: 0.98,
  jawTaper: 0.28,
  browProject: 0.06,
  neckLength: 0.44,
  neckRadius: 0.52,
  jawLine: 0.24,
};

export type BuiltHead = {
  /** Head-only geometry (skull + face), used for skull-based regions. */
  head: THREE.BufferGeometry;
  /** Neck-only geometry (cylinder blended into the head), for neck regions. */
  neck: THREE.BufferGeometry;
  /** Combined mesh for the soft sculpt base pass. */
  combined: THREE.BufferGeometry;
  /** Landmarks (all in head-local units) used by the region painter. */
  landmarks: HeadLandmarks;
};

export type HeadLandmarks = {
  yTop: number;
  yChin: number;
  yNeckBottom: number;
  yCrown: number;
  yBrow: number;
  yEye: number;
  yCheek: number;
  yJawLine: number;
  halfWidth: number;
  depthFront: number;
  depthBack: number;
  neckRadius: number;
};

/**
 * Build a smooth head geometry by deforming a subdivided sphere.
 * No polygon facets in the final surface — vertices are merged and
 * normals are computed for smooth shading.
 */
export function buildProceduralHead(profile: HeadProfile): BuiltHead {
  // 1. Head from a high-res sphere so shading reads as organic sculpture.
  const head = new THREE.SphereGeometry(1, 192, 128);
  const pos = head.attributes.position as THREE.BufferAttribute;

  const { width, height, depthFront, depthBack, jawTaper, browProject, jawLine } = profile;

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // Baseline head-shape scaling (asymmetric depth: face vs occiput).
    const depth = z >= 0 ? depthFront : depthBack;
    x *= width;
    y *= height;
    z *= depth;

    // Lower-face taper toward the chin.
    if (y < 0) {
      const t = Math.min(1, -y / (height * 0.9));
      const taper = 1 - jawTaper * t * t;
      x *= taper;
      // Chin tucks under slightly toward the neck.
      if (z > 0) z += -0.04 * t * t;
    }

    // Brow / forehead forward projection on the front upper face.
    if (z > 0 && y > 0) {
      const browBlend =
        Math.max(0, y / height) * Math.max(0, z / depthFront);
      z += browProject * browBlend;
    }

    // Occiput fullness — slight bulge at back-top of skull.
    if (z < 0 && y > 0) {
      const bulge = (y / height) * (-z / depthBack) * 0.06;
      z -= bulge;
    }

    pos.setXYZ(i, x, y, z);
  }
  pos.needsUpdate = true;

  // ---- Facial feature pass: nose bridge, eye sockets, cheekbones, jawline ----
  // Operate on the deformed positions. Apply localized Gaussian bumps/dips
  // along the +Z (front) face so the head reads unmistakably as a face.
  const pos2 = head.attributes.position as THREE.BufferAttribute;
  const gauss = (dx: number, dy: number, dz: number, sx: number, sy: number, sz: number) =>
    Math.exp(-((dx * dx) / (sx * sx) + (dy * dy) / (sy * sy) + (dz * dz) / (sz * sz)));

  for (let i = 0; i < pos2.count; i++) {
    const x = pos2.getX(i);
    const y = pos2.getY(i);
    const z = pos2.getZ(i);
    // Smooth falloff so features taper toward the sides — no seam at z=0.
    const frontMask = Math.max(0, Math.min(1, (z / depthFront - 0.15) / 0.35));
    if (frontMask <= 0) continue;

    // Nose: vertical ridge from brow down to below cheek line, centred.
    const noseTopY = height * 0.15;
    const noseBotY = -height * 0.05;
    const noseCenterY = (noseTopY + noseBotY) / 2;
    const nose = gauss(x, y - noseCenterY, 0, width * 0.09, height * 0.22, 1)
                 * (z > depthFront * 0.5 ? 1 : 0);
    const noseTipBoost = gauss(x, y - noseBotY * 0.6, 0, width * 0.06, height * 0.08, 1);
    const dzNose = 0.14 * nose + 0.08 * noseTipBoost;

    // Eye sockets: two dips left/right of the nose, at eye line.
    const eyeY = height * 0.18;
    const eyeX = width * 0.28;
    const eyeL = gauss(x - eyeX, y - eyeY, 0, width * 0.13, height * 0.06, 1);
    const eyeR = gauss(x + eyeX, y - eyeY, 0, width * 0.13, height * 0.06, 1);
    const dzEye = -0.075 * (eyeL + eyeR);

    // Cheekbones: soft outward bumps below eyes.
    const cheekY = -height * 0.02;
    const cheekX = width * 0.42;
    const chL = gauss(x - cheekX, y - cheekY, 0, width * 0.22, height * 0.14, 1);
    const chR = gauss(x + cheekX, y - cheekY, 0, width * 0.22, height * 0.14, 1);
    const dzCheek = 0.04 * (chL + chR);

    // Chin: gentle forward push at chin centre.
    const chinY = -height * 0.55;
    const chin = gauss(x, y - chinY, 0, width * 0.18, height * 0.16, 1);
    const dzChin = 0.045 * chin;

    // Mouth line: subtle inward crease.
    const mouthY = -height * 0.28;
    const mouth = gauss(x, y - mouthY, 0, width * 0.28, height * 0.03, 1);
    const dzMouth = -0.02 * mouth;

    const delta = (dzNose + dzEye + dzCheek + dzChin + dzMouth) * frontMask;
    pos2.setXYZ(i, x, y, z + delta);
  }
  pos2.needsUpdate = true;

  const headMerged = mergeVertices(head, 1e-3);
  // Laplacian smoothing pass to soften facet transitions from the
  // Gaussian sculpt without erasing the features.
  laplacianSmooth(headMerged, 2, 0.35);
  headMerged.computeVertexNormals();
  headMerged.computeBoundingBox();
  const hbb = headMerged.boundingBox!;

  // Landmarks are derived from the actual bounding box after deformation,
  // so the same anatomical rules apply to any profile (Woman/Man).
  const yTop = hbb.max.y;
  const yChin = hbb.min.y;
  const H = yTop - yChin;
  const yJawLineAbs = yChin + H * jawLine;

  // 2. Neck: tapered cylinder starting just above chin, blended visually.
  const neckR = width * profile.neckRadius;
  const neckH = profile.neckLength;
  const neck = new THREE.CylinderGeometry(neckR * 0.95, neckR * 1.05, neckH, 48, 6, true);
  // Position so its top sits inside the jaw area (embedded, not floating).
  neck.translate(0, yJawLineAbs - neckH / 2 + 0.02, -0.04);

  // Gently soften the neck top into the jaw by pulling top-ring vertices in +Z.
  const npos = neck.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < npos.count; i++) {
    const y = npos.getY(i);
    // Push the very top ring slightly forward to hug the chin curve.
    if (y > yJawLineAbs - 0.05) {
      const x = npos.getX(i);
      const z = npos.getZ(i);
      npos.setXYZ(i, x * 0.98, y, z + 0.02);
    }
  }
  npos.needsUpdate = true;
  neck.computeVertexNormals();

  const neckMerged = mergeVertices(neck, 1e-4);
  neckMerged.computeVertexNormals();

  // 3. Combined mesh for the base pass (visual only — regions are painted
  //    onto `head` and `neck` separately so anatomy stays clean).
  const combined = mergeGeometries([headMerged, neckMerged]);
  combined.computeVertexNormals();

  const landmarks: HeadLandmarks = {
    yTop,
    yChin,
    yNeckBottom: yJawLineAbs - neckH,
    yCrown: yTop - H * 0.22,
    yBrow: yChin + H * 0.7,
    yEye: yChin + H * 0.6,
    yCheek: yChin + H * 0.42,
    yJawLine: yJawLineAbs,
    halfWidth: Math.max(-hbb.min.x, hbb.max.x),
    depthFront: hbb.max.z,
    depthBack: -hbb.min.z,
    neckRadius: neckR,
  };

  return { head: headMerged, neck: neckMerged, combined, landmarks };
}

/** Merge a list of position+normal geometries into one, non-indexed. */
function mergeGeometries(geoms: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const parts = geoms.map((g) => {
    const c = g.clone();
    for (const k of Object.keys(c.attributes)) {
      if (k !== "position" && k !== "normal") c.deleteAttribute(k);
    }
    if (!c.attributes.normal) c.computeVertexNormals();
    return c.toNonIndexed();
  });
  let count = 0;
  for (const p of parts) count += p.attributes.position.count;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  let off = 0;
  for (const p of parts) {
    const pa = p.attributes.position.array as ArrayLike<number>;
    const na = p.attributes.normal.array as ArrayLike<number>;
    for (let i = 0; i < pa.length; i++) positions[off * 3 + i] = pa[i];
    for (let i = 0; i < na.length; i++) normals[off * 3 + i] = na[i];
    off += p.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  return out;
}

/**
 * Simple Laplacian smoothing on an indexed BufferGeometry: move each vertex
 * toward the average of its edge-neighbours. Cheap, in-place, and enough to
 * hide the sphere's tessellation under the sculpted features.
 */
function laplacianSmooth(geom: THREE.BufferGeometry, iterations: number, lambda: number) {
  const index = geom.index;
  if (!index) return;
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const n = pos.count;
  // Build neighbour adjacency (Set per vertex).
  const neighbours: Set<number>[] = Array.from({ length: n }, () => new Set());
  const idx = index.array as ArrayLike<number>;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    neighbours[a].add(b); neighbours[a].add(c);
    neighbours[b].add(a); neighbours[b].add(c);
    neighbours[c].add(a); neighbours[c].add(b);
  }
  const src = new Float32Array(pos.array as ArrayLike<number>);
  const dst = new Float32Array(src.length);
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < n; i++) {
      let sx = 0, sy = 0, sz = 0, count = 0;
      for (const j of neighbours[i]) {
        sx += src[j * 3]; sy += src[j * 3 + 1]; sz += src[j * 3 + 2];
        count++;
      }
      if (count === 0) {
        dst[i * 3] = src[i * 3]; dst[i * 3 + 1] = src[i * 3 + 1]; dst[i * 3 + 2] = src[i * 3 + 2];
        continue;
      }
      const ax = sx / count, ay = sy / count, az = sz / count;
      dst[i * 3]     = src[i * 3]     + lambda * (ax - src[i * 3]);
      dst[i * 3 + 1] = src[i * 3 + 1] + lambda * (ay - src[i * 3 + 1]);
      dst[i * 3 + 2] = src[i * 3 + 2] + lambda * (az - src[i * 3 + 2]);
    }
    src.set(dst);
  }
  (pos.array as Float32Array).set(src);
  pos.needsUpdate = true;
}