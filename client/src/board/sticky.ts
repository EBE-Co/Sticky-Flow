// Sticky-note visual derivation (pure, I/O-free).
//
// The StickyFlow template (`template.html`) renders each Task as a paper
// sticky note with a colored background and a slight tilt. Those values must be
// STABLE per Task (a card should not change color/angle on every render) so we
// derive them deterministically from the Task id. Same id ⇒ same color + tilt.

/**
 * Sticky-note background palette ported from the template's note colors
 * (yellow / pink / blue / green) plus two extra hues so larger boards stay
 * visually varied. Written as literal Tailwind arbitrary-value classes so the
 * Tailwind content scanner emits them.
 */
const STICKY_COLOR_CLASSES = [
  'bg-[#FFEB3B]',
  'bg-[#F48FB1]',
  'bg-[#90CAF9]',
  'bg-[#A5D6A7]',
  'bg-[#FFCC80]',
  'bg-[#CE93D8]',
] as const;

/** Number of discrete tilt steps between {@link MIN_TILT} and {@link MAX_TILT}. */
const TILT_STEPS = 9;
const MIN_TILT = -2;
const TILT_STEP_DEG = 0.5;

/**
 * Deterministic, non-negative 32-bit hash of a string. Used only for stable
 * presentation choices (color/tilt) — not for security.
 */
export function hashId(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

/**
 * Pick a stable sticky-note background class for a Task id. The same id always
 * maps to the same color.
 */
export function stickyColorClass(id: string): string {
  return STICKY_COLOR_CLASSES[hashId(id) % STICKY_COLOR_CLASSES.length] as string;
}

/**
 * Derive a stable tilt (in degrees, within [-2, 2]) for a Task id. The same id
 * always maps to the same angle, giving each note a fixed, slightly-rotated
 * "pinned paper" look.
 */
export function stickyTilt(id: string): number {
  const index = hashId(id) % TILT_STEPS;
  return MIN_TILT + index * TILT_STEP_DEG;
}
