// Region IDs match the existing 2D headache map exactly.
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