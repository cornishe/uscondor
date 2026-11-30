/**
 * Publication rounding (SPEC §5.1): 4 decimal places, half away from zero.
 * Returns a string so the published value is never re-interpreted as a float.
 */
export const PUBLISHED_DECIMALS = 4;

export function roundPublished(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`Cannot round non-finite value: ${value}`);
  const scale = 10 ** PUBLISHED_DECIMALS;
  const sign = value < 0 ? -1 : 1;
  const rounded = (sign * Math.round(Math.abs(value) * scale)) / scale;
  return rounded.toFixed(PUBLISHED_DECIMALS);
}
