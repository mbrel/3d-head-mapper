// Region IDs match the existing 2D headache map, with three exceptions:
// nose, left_ear, right_ear are 3D-only exploratory additions and have no
// counterpart in the 2D map.
export const HEAD_REGION_IDS = [
  "forehead",
  "left_temple",
  "right_temple",
  "left_eye",
  "right_eye",
  "nose",
  "left_ear",
  "right_ear",
  "left_jaw",
  "right_jaw",
  "left_neck",
  "right_neck",
  "left_cervical",
  "right_cervical",
  "crown",
  "back_head_upper",
  "back_head_lower",
] as const;

export type HeadRegionId = (typeof HEAD_REGION_IDS)[number];

export const HEAD_REGION_LABELS: Record<HeadRegionId, string> = {
  forehead: "Forehead",
  left_temple: "Left temple",
  right_temple: "Right temple",
  left_eye: "Left eye / orbital",
  right_eye: "Right eye / orbital",
  nose: "Nose",
  left_ear: "Left ear",
  right_ear: "Right ear",
  left_jaw: "Left jaw",
  right_jaw: "Right jaw",
  left_neck: "Left neck",
  right_neck: "Right neck",
  left_cervical: "Left cervical",
  right_cervical: "Right cervical",
  crown: "Crown",
  back_head_upper: "Upper occipital",
  back_head_lower: "Suboccipital",
};