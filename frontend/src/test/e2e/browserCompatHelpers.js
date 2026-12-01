/**
 * Default tolerance for sub-pixel layout rounding and scrollbar gutters.
 */
export const VIEWPORT_OVERFLOW_TOLERANCE = 2;

/** Returns whether a layout edge fits within the viewport and tolerance. */
export function fitsWithinViewport(
  edge,
  viewportWidth,
  tolerance = VIEWPORT_OVERFLOW_TOLERANCE,
) {
  return edge <= viewportWidth + tolerance;
}
