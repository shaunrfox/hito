// What a buyer picks, and the print it stands for. The page and the lab file both
// start from `artOptions`, so the buyer sees the same drawing the lab gets.
import { tidyName } from '../src/codec/names.ts';
import { lookFor, type StyleKey } from '../src/look/look.ts';
import { type ArtOptions, sizesFor } from '../src/print/art.ts';

export type ShopSize = '8x10' | '11x14';
export type Order = { first: string; second: string; style: StyleKey; size: ShopSize };

/** Unframed, shipping included, in dollars. Placeholders: see docs/print-labs.md. */
export const PRICES: Record<ShopSize, number> = { '8x10': 49, '11x14': 59 };
export const SHOP_SIZES = Object.keys(PRICES) as ShopSize[];
export const LONGEST_NAME = 40;

export const artOptions = ({ first, second, style, size }: Order): Omit<ArtOptions, 'names'> => ({
  first: tidyName(first),
  second: tidyName(second),
  rule: 'hito',
  layout: 'lettered',
  style,
  size,
});

/** The sizes these names can be printed at. */
export const sizesOffered = ({ first, second, style }: Order): ShopSize[] => {
  const fit = sizesFor({ first, second, rule: 'hito', layout: 'lettered', look: lookFor('hito', style) });
  return SHOP_SIZES.filter((size) => fit.includes(size));
};

/** What stops this order, in words for the buyer. Null when it can be bought. */
export const blocker = (order: Order): string | null => {
  const names = [order.first, order.second].map(tidyName);
  if (names.includes('')) return 'Type two names to buy this print.';
  if (names.some((name) => Array.from(name).length > LONGEST_NAME))
    return `Each name can have up to ${String(LONGEST_NAME)} letters.`;
  if (!sizesOffered(order).includes(order.size)) return 'These names are too long for this size. Try the bigger one.';
  return null;
};
