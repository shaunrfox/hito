// Lays out a finished print in inches, from two names. No fonts, no files, no
// browser: the outlines of the letters come in ready made from lettering.ts,
// and the pattern's shapes come from look.ts, the same as on the shop's screen.
import { tidyName } from '../codec/names.ts';
import { cellsOf, type Layout, type Rule, weave } from '../codec/weave.ts';
import { type Colourway, drawing, type Look, lookFor } from '../look/look.ts';
import type { Lettering, Line, Step } from './lettering.ts';
import { LAB_SIZES, type LabSize, labSizes, turned } from './sizes.ts';

const MM_PER_IN = 25.4;

/** Smaller cells than this are too fine to print, see and read back. */
export const MIN_CELL_MM = 1.5;
/** Type sizes below this many points are hard to read. Single capitals can go smaller. */
export const MIN_NAME_PT = { caption: 6, lettered: 4 };
/** Letters on the edges: dark over a line that starts with a stitch, pale over the rest. */
export const EDGE_INKS = { dark: '#16242c', pale: '#8fa6b1' };
/** What a lab trims off each side when it asks for bleed. */
export const BLEED = 0.125;

export type ArtOptions = {
  first: string;
  second: string;
  rule?: Rule;
  layout?: Layout;
  size?: LabSize;
  /** Paper past the trim line on every side, 1/8 in. */
  bleed?: boolean;
  /** Colours, tint, thread width, gaps. Anything left out is the look we sell. */
  look?: Partial<Look>;
  /** The names, from `makeLetterer` with the same names and layout. False leaves them off. */
  names: Lettering | false;
};

type Box = { x: number; y: number; width: number; height: number };

/** Outlines on the paper. `x` is the left end, `y` the baseline, `em` the letter size. */
export type Placed = Line & { x: number; y: number; em: number; pale: boolean };

/** Every shape in inches, back to front. The SVG and the PDF both draw these. */
export type Shapes = {
  /** The cloth and stitches are cut off at this box. */
  box: Box;
  tint: Step[];
  stitches: Step[];
  stitchWidth: number;
  cap: 'round' | 'butt';
  dots: Step[];
  dotColour: string;
  names: Step[];
  /** Letters in the paler ink. */
  pale: Step[];
  inks: { names: string; pale: string };
};

/** Everything on the paper. Inches from the top left trim corner. */
export type Art = {
  size: LabSize;
  layout: Layout;
  /** The paper as it hangs. A lettered print of a wide pattern lies on its side. */
  orientation: 'portrait' | 'landscape';
  width: number;
  height: number;
  /** 0, or how far the paper runs past the trim. */
  bleed: number;
  colours: Colourway;
  pattern: {
    /** Where thread (0, 0) crosses. The cloth can start a little before it. */
    x: number;
    y: number;
    cell: number;
    cols: number;
    rows: number;
    rule: Rule;
    /** The cloth, edge to edge. */
    box: Box;
    /** True when one side of the cloth is coloured. */
    tint: boolean;
  };
  names: Placed[];
  /** Compare with MIN_CELL_MM. */
  cellMm: number;
  /** Type size of the names. A capital is about two thirds as tall. Null with no names. */
  letterPt: number | null;
  /** Letters that no font has. They would not print. */
  missing: string[];
  /** Plain sentences. Empty when the print is good to go. */
  problems: string[];
  drawn: Shapes;
  svg: string;
};

// - - - Room on the paper - - -

/** Shares of the paper's short side. */
const MARGIN = { caption: 0.12, lettered: 0.13 };
const NAME = 0.026;
/** In letter sizes: pattern to the first line of the caption, and line to line. */
const GAP = 2.6;
const LEADING = 1.7;
/** Height of a capital letter, in letter sizes. */
const CAPS = 0.66;
/** In cells, for letters on the edges: how tall a capital is, and pattern to letters. */
const EDGE_CAPS = 0.68;
const EDGE_GAP = 1;
/** Largest cell on a lettered print, as a share of the short side, so short names stay calm. */
const EDGE_CELL = 0.065;
/** In cells: least space between two letters, when a script is taller or wider than capitals. */
const EDGE_SPACE = 0.2;

const place = (cells: { width: number; height: number }, size: LabSize, layout: Layout) => {
  const kind = layout === 'lettered' ? 'lettered' : 'caption';
  const ways = kind === 'lettered' ? (['portrait', 'landscape'] as const) : (['portrait'] as const);
  return ways
    .map((orientation) => {
      const { width, height } = turned(labSizes[size], orientation);
      const short = Math.min(width, height);
      const margin = short * MARGIN[kind];
      const em = short * NAME;
      // Room for two lines is kept free under every caption print, so all prints match.
      const below = kind === 'caption' ? em * (GAP + LEADING + CAPS) : 0;
      const cell = Math.min(
        (width - 2 * margin) / cells.width,
        (height - 2 * margin - below) / cells.height,
        kind === 'lettered' ? short * EDGE_CELL : Number.POSITIVE_INFINITY,
      );
      return { orientation, width, height, em, cell };
    })
    .reduce((best, next) => (next.cell > best.cell + 1e-9 ? next : best));
};

const lookOf = (rule: Rule, look?: Partial<Look>): Look => ({ ...lookFor(rule), ...look });

export type SizeReport = {
  size: LabSize;
  orientation: 'portrait' | 'landscape';
  cols: number;
  rows: number;
  /** Compare with MIN_CELL_MM. */
  cellMm: number;
  /** Type size of the names, before a long caption or a tall script makes them smaller. */
  letterPt: number;
  fits: boolean;
};

/** How two names come out at every paper size. Needs no fonts, so a shop can call it as you type. */
export const sizeReport = ({
  first,
  second,
  rule = 'running',
  layout = 'mirror',
  look,
}: Omit<ArtOptions, 'names' | 'size' | 'bleed'>): SizeReport[] => {
  const woven = weave(tidyName(first), tidyName(second), layout, rule);
  const cloth = drawing(woven, lookOf(rule, look));
  return LAB_SIZES.map((size) => {
    const { orientation, cell, em } = place(cloth, size, layout);
    const mm = cell * MM_PER_IN;
    const letterPt = 72 * (layout === 'lettered' ? (EDGE_CAPS / CAPS) * cell : em);
    return { size, orientation, ...cellsOf(woven), cellMm: mm, letterPt, fits: mm >= MIN_CELL_MM };
  });
};

/** The paper sizes these names can be sold at. Empty when they are too long for all. */
export const sizesFor = (names: Parameters<typeof sizeReport>[0]) =>
  sizeReport(names).filter((report) => report.fits).map((report) => report.size);

// - - - The names - - -

/** One line under the pattern if it fits at nearly full size, else two. */
const captionLines = ({ one, two }: Lettering, em: number, room: number) => {
  if (!one) return { lines: [], em };
  const lines = one.width * em * 0.85 <= room ? [one] : two;
  return { lines, em: Math.min(em, ...lines.map((line) => room / line.width)) };
};

/** Letters along the top and down the left side, each centred on its own line. */
const edgeLetters = (
  { across, down }: NonNullable<Lettering['edges']>,
  { x, y, cell, rule, box }: Art['pattern'],
): Placed[] => {
  // In `hito` a line is a strip of cells, so its middle is half a cell on.
  const middle = (at: number) => (at + (rule === 'hito' ? 0.5 : 0)) * cell;
  const widest = (marks: Line[]) => Math.max(0.1, ...marks.map((mark) => mark.width));
  /** How far the ink of any letter reaches above and below the line of type. */
  const reach = (marks: Line[]) => {
    const ys = marks.flatMap((mark) => mark.steps.flatMap(([, ...n]) => n.filter((_, i) => i % 2 === 1)));
    return { up: ys.reduce((a, b) => Math.max(a, -b), 0), down: ys.reduce((a, b) => Math.max(a, b), 0) };
  };
  const tops = reach(across);
  const sides = reach(down);
  // Every letter on the print has the same size, small enough for the largest one.
  const room = (1 - EDGE_SPACE) * cell;
  const em = Math.min(
    (EDGE_CAPS / CAPS) * cell,
    room / widest(across),
    room / Math.max(0.1, sides.up + sides.down),
  );
  const column = box.x - EDGE_GAP * cell - (widest(down) / 2) * em;
  return [
    ...across.map((mark) => ({
      ...mark,
      em,
      pale: !mark.dark,
      x: x + middle(mark.at) - (mark.width * em) / 2,
      y: box.y - EDGE_GAP * cell - tops.down * em,
    })),
    ...down.map((mark) => ({
      ...mark,
      em,
      pale: !mark.dark,
      x: column - (mark.width * em) / 2,
      y: y + middle(mark.at) + ((sides.up - sides.down) / 2) * em,
    })),
  ];
};

// - - - The print - - -

export const makeArt = (options: ArtOptions): Art => {
  const { rule = 'running', layout = 'mirror', size = '8x10', names } = options;
  const look = lookOf(rule, options.look);
  const { colours } = look;
  for (const part of ['thread', 'tint', 'dot', 'paper', 'ink'] as const)
    if (!/^#[0-9a-f]{6}$/i.test(colours[part]))
      throw new Error(`The ${part} colour must look like #6fa9c4, not ${colours[part]}.`);
  if (names && (layout === 'lettered') !== (names.edges !== null))
    throw new Error('The names were set for another layout.');

  const woven = weave(tidyName(options.first), tidyName(options.second), layout, rule);
  const cloth = drawing(woven, look);
  const { orientation, width, height, em, cell } = place(cloth, size, layout);
  const caption = names && !names.edges ? captionLines(names, em, cloth.width * cell) : { lines: [], em };

  // The pattern sits in the middle, or the pattern and its caption do together.
  const below =
    caption.lines.length > 0 ? em * GAP + caption.em * (CAPS + LEADING * (caption.lines.length - 1)) : 0;
  const box = {
    x: (width - cloth.width * cell) / 2,
    y: (height - cloth.height * cell - below) / 2,
    width: cloth.width * cell,
    height: cloth.height * cell,
  };
  const pattern: Art['pattern'] = {
    x: box.x - cloth.x * cell,
    y: box.y - cloth.y * cell,
    cell,
    ...cellsOf(woven),
    rule,
    box,
    tint: cloth.tint !== '',
  };
  const placed: Placed[] =
    names && names.edges
      ? edgeLetters(names.edges, pattern)
      : caption.lines.map((line, i) => ({
          ...line,
          em: caption.em,
          pale: false,
          x: (width - line.width * caption.em) / 2,
          y: box.y + box.height + em * GAP + caption.em * (CAPS + LEADING * i),
        }));

  const mm = cell * MM_PER_IN;
  const missing = names ? names.missing : [];
  const problems: string[] = [];
  if (missing.length > 0) problems.push(`No font has these characters: ${missing.join(' ')}`);
  if (mm < MIN_CELL_MM)
    problems.push(`The stitches are too small at ${size}: ${mm.toFixed(2)} mm cells, and ${String(MIN_CELL_MM)} mm is the least.`);
  const letterPt = placed.length > 0 ? 72 * Math.min(...placed.map((line) => line.em)) : null;
  if (letterPt !== null && letterPt < MIN_NAME_PT[layout === 'lettered' ? 'lettered' : 'caption'])
    problems.push(`The names are too small at ${size}: ${letterPt.toFixed(1)} pt.`);

  const onPaper = (steps: Step[], x: number, y: number, scale: number) =>
    steps.map(([type, ...n]): Step => [type, ...n.map((v, i) => (i % 2 === 0 ? x : y) + v * scale)]);
  const letters = (pale: boolean) =>
    placed.filter((line) => line.pale === pale).flatMap((line) => onPaper(line.steps, line.x, line.y, line.em));
  const art = {
    size,
    layout,
    orientation,
    width,
    height,
    bleed: options.bleed ? BLEED : 0,
    colours,
    pattern,
    names: placed,
    cellMm: mm,
    letterPt,
    missing,
    problems,
    drawn: {
      box,
      tint: onPaper(parsePath(cloth.tint), pattern.x, pattern.y, cell),
      stitches: onPaper(parsePath(cloth.thread), pattern.x, pattern.y, cell),
      dots: cloth.dots.flatMap(({ x, y }) =>
        onPaper(circle(x, y, cloth.dotRadius), pattern.x, pattern.y, cell),
      ),
      dotColour: cloth.tint === '' ? colours.dot : colours.thread,
      stitchWidth: cloth.threadWidth * cell,
      cap: cloth.cap,
      names: letters(false),
      pale: letters(true),
      inks: layout === 'lettered' ? { names: EDGE_INKS.dark, pale: EDGE_INKS.pale } : { names: colours.ink, pale: colours.ink },
    },
  };
  return { ...art, svg: toSvg(art) };
};

/** A circle as four curves. */
const circle = (x: number, y: number, r: number): Step[] => {
  const k = r * 0.5523;
  return [
    ['M', x + r, y],
    ['C', x + r, y + k, x + k, y + r, x, y + r],
    ['C', x - k, y + r, x - r, y + k, x - r, y],
    ['C', x - r, y - k, x - k, y - r, x, y - r],
    ['C', x + k, y - r, x + r, y - k, x + r, y],
    ['Z'],
  ];
};

/** Reads the path text of look.ts: M, L, h, v and Z. */
const parsePath = (d: string): Step[] => {
  let x = 0;
  let y = 0;
  return Array.from(d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g), ([, type, text]): Step => {
    const n = text.trim() === '' ? [] : text.trim().split(/[\s,]+/).map(Number);
    if (type === 'Z' && n.length === 0) return ['Z'];
    if ((type === 'M' || type === 'L') && n.length === 2) [x, y] = n;
    else if (type === 'h' && n.length === 1) x += n[0];
    else if (type === 'v' && n.length === 1) y += n[0];
    else throw new Error(`Unknown path step ${type}${text}.`);
    return [type === 'M' ? 'M' : 'L', x, y];
  });
};

const short = (n: number) => String(Number(n.toFixed(5)));

const toSvg = ({ width, height, bleed, colours, drawn }: Omit<Art, 'svg'>) => {
  const w = short(width + 2 * bleed);
  const h = short(height + 2 * bleed);
  const d = (steps: Step[]) => steps.map(([type, ...n]) => type + n.map(short).join(' ')).join('');
  const [bx, by, bw, bh] = [drawn.box.x, drawn.box.y, drawn.box.width, drawn.box.height].map(short);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}in" height="${h}in" viewBox="${short(-bleed)} ${short(-bleed)} ${w} ${h}">`,
    `<rect x="${short(-bleed)}" y="${short(-bleed)}" width="${w}" height="${h}" fill="${colours.paper}"/>`,
    // A nested svg cuts the cloth at its box. Unlike a clipPath it needs no id,
    // so many prints can share a page.
    `<svg x="${bx}" y="${by}" width="${bw}" height="${bh}" viewBox="${bx} ${by} ${bw} ${bh}">`,
    drawn.tint.length > 0 ? `<path class="cloth" fill="${colours.tint}" d="${d(drawn.tint)}"/>` : '',
    drawn.dots.length > 0 ? `<path class="dots" fill="${drawn.dotColour}" d="${d(drawn.dots)}"/>` : '',
    `<path class="stitches" fill="none" stroke="${colours.thread}" stroke-width="${short(drawn.stitchWidth)}" stroke-linecap="${drawn.cap}" d="${d(drawn.stitches)}"/>`,
    '</svg>',
    drawn.names.length > 0 ? `<path class="names" fill="${drawn.inks.names}" d="${d(drawn.names)}"/>` : '',
    drawn.pale.length > 0 ? `<path class="names" fill="${drawn.inks.pale}" d="${d(drawn.pale)}"/>` : '',
    '</svg>',
  ].join('');
};
