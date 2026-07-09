// Region IDs match the existing 2D headache map exactly so this spike
// could later swap in without changing product data.
export const HEAD_REGION_IDS = [
  "forehead",
  "left_temple",
  "right_temple",
  "left_jaw",
  "right_jaw",
  "left_neck",
  "right_neck",
  "crown",
  "back_head",
] as const;

export type HeadRegionId = (typeof HEAD_REGION_IDS)[number];

export const HEAD_REGION_LABELS: Record<HeadRegionId, string> = {
  forehead: "Forehead",
  left_temple: "Left temple",
  right_temple: "Right temple",
  left_jaw: "Left jaw",
  right_jaw: "Right jaw",
  left_neck: "Left neck",
  right_neck: "Right neck",
  crown: "Crown",
  back_head: "Back of head",
};

/**
 * Each region is a patch of the head ellipsoid described in spherical coords.
 *  - phiStart / phiLength : azimuth around Y (0 = +Z, front)
 *  - thetaStart / thetaLength : polar from +Y (top)
 * Neck regions sit on a separate cylinder below the head.
 */
export type HeadPatch = {
  kind: "head";
  phiStart: number;
  phiLength: number;
  thetaStart: number;
  thetaLength: number;
};

export type NeckPatch = {
  kind: "neck";
  phiStart: number;
  phiLength: number;
};

export type RegionPatch = HeadPatch | NeckPatch;

const DEG = Math.PI / 180;

export const REGION_PATCHES: Record<HeadRegionId, RegionPatch> = {
  crown: {
    kind: "head",
    phiStart: 0,
    phiLength: 360 * DEG,
    thetaStart: 0,
    thetaLength: 30 * DEG,
  },
  forehead: {
    kind: "head",
    phiStart: -35 * DEG,
    phiLength: 70 * DEG,
    thetaStart: 30 * DEG,
    thetaLength: 30 * DEG,
  },
  left_temple: {
    kind: "head",
    // viewer's left = model's +X side. phi measured from +Z toward +X.
    phiStart: 35 * DEG,
    phiLength: 55 * DEG,
    thetaStart: 30 * DEG,
    thetaLength: 40 * DEG,
  },
  right_temple: {
    kind: "head",
    phiStart: -90 * DEG,
    phiLength: 55 * DEG,
    thetaStart: 30 * DEG,
    thetaLength: 40 * DEG,
  },
  left_jaw: {
    kind: "head",
    phiStart: 0,
    phiLength: 55 * DEG,
    thetaStart: 70 * DEG,
    thetaLength: 30 * DEG,
  },
  right_jaw: {
    kind: "head",
    phiStart: -55 * DEG,
    phiLength: 55 * DEG,
    thetaStart: 70 * DEG,
    thetaLength: 30 * DEG,
  },
  back_head: {
    kind: "head",
    phiStart: 125 * DEG,
    phiLength: 110 * DEG,
    thetaStart: 20 * DEG,
    thetaLength: 70 * DEG,
  },
  left_neck: {
    kind: "neck",
    phiStart: 0,
    phiLength: 120 * DEG,
  },
  right_neck: {
    kind: "neck",
    phiStart: -120 * DEG,
    phiLength: 120 * DEG,
  },
};

// Ellipsoid scale for the head mesh (a bit taller than wide).
export const HEAD_SCALE: [number, number, number] = [1, 1.2, 1];
export const HEAD_RADIUS = 1;

// Neck geometry sits below the head.
export const NECK_RADIUS = 0.45;
export const NECK_HEIGHT = 0.8;
export const NECK_CENTER_Y = -HEAD_SCALE[1] - NECK_HEIGHT / 2 + 0.15;