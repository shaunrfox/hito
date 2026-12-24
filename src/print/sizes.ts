/** A paper size in inches, as it stands upright. */
export type PageSize = { width: number; height: number };

/** Card sizes for the print preview. */
export const pageSizes = {
  postcard: { width: 4, height: 6 },
  card5x7: { width: 5, height: 7 },
} satisfies Record<string, PageSize>;

/** Sizes a print lab makes. */
export type LabSize = '5x7' | '8x10' | '11x14';
export const labSizes: Record<LabSize, PageSize> = {
  '5x7': { width: 5, height: 7 },
  '8x10': { width: 8, height: 10 },
  '11x14': { width: 11, height: 14 },
};
export const LAB_SIZES = Object.keys(labSizes) as LabSize[];

/** Turns a size to an orientation, whichever way round it was given. */
export const turned = ({ width, height }: PageSize, orientation: 'portrait' | 'landscape'): PageSize => {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  return orientation === 'landscape' ? { width: long, height: short } : { width: short, height: long };
};
