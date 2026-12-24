// How a weave is drawn. One pure function gives the shapes to the shop, the
// trial page and the print files, so all three always match.
import { cellsOf, cloth, hasStitch, stitches, type Weave } from '../codec/weave.ts';

export type Colourway = {
  key: string;
  name: string;
  /** The stitches. */
  thread: string;
  /** The tinted cloth. */
  tint: string;
  /** The dots on a lettered print, on bare cloth. On tinted cloth they take the thread colour. */
  dot: string;
  /** The bare cloth and the margin. */
  paper: string;
  /** Lettering. */
  ink: string;
};

/**
 * All four share the same steps of lightness: thread about L* 50, tint about
 * L* 87 to 89, bare paper 100. So any of them reads the same to a camera, and
 * thread stands out from tint by at least 3.2 to 1 and from paper by 4.4 to 1.
 * Every thread and tint sits inside a coated CMYK press (within dE 2.0).
 * Paper is plain white on purpose: it prints no ink, so the stock shows.
 */
export const COLOURWAYS: Colourway[] = [
  { key: 'blue', name: 'Hito blue', thread: '#4a7c94', tint: '#c3dde9', dot: '#a4cbdc', paper: '#ffffff', ink: '#59717d' },
  { key: 'rose', name: 'Rose clay', thread: '#a9655a', tint: '#f0d5cc', dot: '#deb0a4', paper: '#ffffff', ink: '#7a5a53' },
  { key: 'sage', name: 'Sage', thread: '#5f7f62', tint: '#d3e1cf', dot: '#abc4a8', paper: '#ffffff', ink: '#566a57' },
  { key: 'wheat', name: 'Wheat', thread: '#94702f', tint: '#f0dfb8', dot: '#d9bd7c', paper: '#ffffff', ink: '#6f6047' },
];

/**
 * `selvedge`: the pattern runs on for half a cell past the last thread, so it
 * looks cut from a longer cloth. `plain`: it stops at the last thread.
 */
export type Edge = 'selvedge' | 'plain';

export type Look = {
  colours: Colourway;
  /** Thread width, as a share of one cell. */
  thread: number;
  /** Bare cloth between the tips of two stitches in a row, as a share of one cell. */
  gap: number;
  cap: 'round' | 'butt';
  edge: Edge;
  /** Draw the tinted cloth. */
  tint: boolean;
  /** Dot radius, as a share of one cell. */
  dot: number;
  /** Dots in the lettering colour, not the pale one. */
  darkDots: boolean;
  /** A quarter circle in each corner where two stitches meet. */
  petals: boolean;
  /** A line around the pattern, with a warm fill inside. */
  frame: boolean;
};

/** The look we sell. Spread it to change one part: `{ ...LOOK, colours: COLOURWAYS[1] }`. */
export const LOOK: Look = {
  colours: COLOURWAYS[0],
  thread: 0.2,
  gap: 0.16,
  cap: 'round',
  edge: 'selvedge',
  tint: true,
  dot: 0.13,
  darkDots: false,
  petals: false,
  frame: false,
};

export type StyleKey = 'plain' | 'running' | 'seeds' | 'petals' | 'framed';

/**
 * The five card styles of the first Hito, for prints in its own rule. The dots
 * carry the names, so every style has them, and only in the cells that need one.
 */
export const STYLES: { key: StyleKey; label: string; look: Partial<Look> }[] = [
  { key: 'plain', label: 'Plain', look: {} },
  { key: 'running', label: 'Running stitch', look: { thread: 0.13, gap: 0.36, dot: 0.09 } },
  { key: 'seeds', label: 'Seeds', look: { thread: 0.09, gap: 0.22, dot: 0.17, darkDots: true } },
  { key: 'petals', label: 'Petals', look: { thread: 0.1, dot: 0.09, petals: true, darkDots: true } },
  { key: 'framed', label: 'Framed', look: { dot: 0.08, darkDots: true, petals: true, frame: true } },
];

/** Hito's own rule keeps the first Hito's thinner, unbroken lines, and has styles. */
export const lookFor = (rule: Weave['rule'], style: StyleKey = 'plain'): Look =>
  rule === 'hito'
    ? { ...LOOK, gap: 0, thread: 0.14, ...STYLES.find((s) => s.key === style)?.look }
    : LOOK;

export type Drawing = {
  /** The box that holds everything, in cells. Use as the SVG viewBox. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Filled path. Empty when there is no tint. */
  tint: string;
  /** Stroked path. */
  thread: string;
  threadWidth: number;
  cap: 'round' | 'butt';
  /** The middles of the dots. */
  dots: { x: number; y: number }[];
  dotRadius: number;
  dotColour: string;
  /** Everything to draw, back to front. Paths use only M, L, C, h, v and Z. */
  layers: Layer[];
};

export type Layer = { part: 'ground' | 'cloth' | 'petals' | 'dots' | 'stitches' | 'frame'; path: string; colour: string } & (
  | { stroke: number; cap: 'round' | 'butt' }
  | { stroke?: undefined }
);

const PETAL = 0.5;
/** Clear space between the outer thread and the frame, and the frame's width. */
const FRAME = { gap: 0.4, width: 0.22 };
const GROUND = '#fffdf3';

/** How far a control point sits along the tangent, for a quarter circle. */
const ARC = 0.5523;
const circle = (x: number, y: number, r: number) => {
  const k = r * ARC;
  const c = (...p: number[]) => `C${p.map(n).join(' ')}`;
  return `M${n(x + r)} ${n(y)}${c(x + r, y + k, x + k, y + r, x, y + r)}${c(x - k, y + r, x - r, y + k, x - r, y)}${c(x - r, y - k, x - k, y - r, x, y - r)}${c(x + k, y - r, x + r, y - k, x + r, y)}Z`;
};
const petal = (x: number, y: number) => {
  const far = n(PETAL);
  const k = PETAL * ARC;
  return `M${n(x)} ${n(y)}L${n(x + PETAL)} ${n(y)}C${n(x + PETAL)} ${n(y + k)} ${n(x + k)} ${n(y + PETAL)} ${n(x)} ${n(y + Number(far))}Z`;
};
const box = (x: number, y: number, w: number, h: number) =>
  `M${n(x)} ${n(y)}L${n(x + w)} ${n(y)}L${n(x + w)} ${n(y + h)}L${n(x)} ${n(y + h)}Z`;
/** Half a cell of cloth past the last thread. */
const SELVEDGE = 0.5;
/** How much of each tint corner is cut off, in cells. */
const CORNER = 0.1;

const n = (value: number) => String(Math.round(value * 1000) / 1000);

/** Tinted cells with one extra cell on every side, so (0, 0) is the cell at -1, -1. */
const widerCloth = (weave: Weave, inner: boolean[][]) => {
  const { cols, rows } = cellsOf(weave);
  const crosses = (x: number, y: number, across: boolean) => hasStitch(weave, x, y, across);
  const wide = inner.map((row, y) => [
    row[0] !== crosses(0, y, false),
    ...row,
    row[cols - 1] !== crosses(cols, y, false),
  ]);
  const top = wide[0].map((on, i) => on !== crosses(i - 1, 0, true));
  const bottom = wide[rows - 1].map((on, i) => on !== crosses(i - 1, rows, true));
  return [top, ...wide, bottom];
};

/** The outline of the true cells as closed loops. `xs`, `ys` are the grid lines. */
const outline = (cells: boolean[][], xs: number[], ys: number[]) => {
  const on = (x: number, y: number) => cells[y]?.[x] ?? false;
  const wide = xs.length;
  const next = new Map<number, number[]>();
  const edge = (x0: number, y0: number, x1: number, y1: number) => {
    const from = y0 * wide + x0;
    const to = y1 * wide + x1;
    const list = next.get(from);
    if (list) list.push(to);
    else next.set(from, [to]);
  };
  // The tint is always on the right hand of the walk.
  for (let y = 0; y < ys.length; y++)
    for (let x = 0; x < xs.length; x++) {
      if (on(x, y) && !on(x, y - 1)) edge(x, y, x + 1, y);
      if (!on(x, y) && on(x, y - 1)) edge(x + 1, y, x, y);
      if (on(x, y) && !on(x - 1, y)) edge(x, y + 1, x, y);
      if (!on(x, y) && on(x - 1, y)) edge(x, y, x, y + 1);
    }
  const right = wide - 1;
  const bottom = ys.length - 1;
  // Corners are cut off a little, so no tint pokes out between two stitches.
  // Corners on the outside box stay square.
  const near = (x: number, y: number, toX: number, toY: number) =>
    x === 0 || y === 0 || x === right || y === bottom
      ? `${n(xs[x])} ${n(ys[y])}`
      : `${n(xs[x] + CORNER * Math.sign(toX - x))} ${n(ys[y] + CORNER * Math.sign(toY - y))}`;
  let path = '';
  for (const start of next.keys()) {
    const loop: number[] = [];
    for (let to = next.get(start)?.pop(); to !== undefined; to = next.get(to)?.pop()) loop.push(to);
    if (loop.length === 0) continue;
    const points: string[] = [];
    loop.forEach((at, i) => {
      const from = loop[(i + loop.length - 1) % loop.length];
      const to = loop[(i + 1) % loop.length];
      const [x, y] = [at % wide, Math.floor(at / wide)];
      const [x0, y0] = [from % wide, Math.floor(from / wide)];
      const [x1, y1] = [to % wide, Math.floor(to / wide)];
      if ((x0 === x && x1 === x) || (y0 === y && y1 === y)) return;
      points.push(near(x, y, x0, y0));
      const after = near(x, y, x1, y1);
      if (after !== points[points.length - 1]) points.push(after);
    });
    path += `M${points.join('L')}Z`;
  }
  return path;
};

/** Shapes for a weave, in cell units. Thread (0, 0) is the top left crossing. */
export const drawing = (weave: Weave, look: Look = LOOK): Drawing => {
  const { cols, rows } = cellsOf(weave);
  // Round caps reach past the line's ends, so the line itself stops shorter.
  const cut = look.gap / 2 + (look.cap === 'round' && look.gap > 0 ? look.thread / 2 : 0);
  const long = Math.max(0.01, 1 - 2 * cut);
  let thread = '';
  for (const s of stitches(weave))
    thread += s.across
      ? `M${n(s.x + cut)} ${String(s.y)}h${n(long)}`
      : `M${String(s.x)} ${n(s.y + cut)}v${n(long)}`;

  const inner = look.tint ? cloth(weave) : null;
  // Only running stitch has a cloth that can run on past its last thread.
  const over = weave.rule === 'running' && look.edge === 'selvedge' ? SELVEDGE : 0;
  if (over > 0) {
    const short = over - cut;
    for (let y = 0; y <= rows; y++) {
      if (hasStitch(weave, -1, y, true)) thread += `M${n(-over)} ${String(y)}h${n(short)}`;
      if (hasStitch(weave, cols, y, true)) thread += `M${n(cols + cut)} ${String(y)}h${n(short)}`;
    }
    for (let x = 0; x <= cols; x++) {
      if (hasStitch(weave, x, -1, false)) thread += `M${String(x)} ${n(-over)}v${n(short)}`;
      if (hasStitch(weave, x, rows, false)) thread += `M${String(x)} ${n(rows + cut)}v${n(short)}`;
    }
  }

  const lines = (count: number) => Array.from({ length: count + 1 }, (_, i) => i);
  const tint = !inner
    ? ''
    : over > 0
      ? outline(widerCloth(weave, inner), [-over, ...lines(cols), cols + over], [-over, ...lines(rows), rows + over])
      : outline(inner, lines(cols), lines(rows));

  // At a cut edge the box trims the thread flat. Elsewhere it leaves room for it.
  const framed = look.frame && over === 0;
  const pad = framed ? FRAME.gap + FRAME.width : over > 0 ? over : look.thread / 2;
  const dots = (weave.dots ?? []).flatMap((row, y) => row.flatMap((on, x) => (on ? [{ x: x + 0.5, y: y + 0.5 }] : [])));
  const { colours } = look;
  const dotColour = tint !== '' ? colours.thread : look.darkDots ? colours.ink : colours.dot;
  let petals = '';
  if (look.petals)
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++)
        if (hasStitch(weave, x, y, true) && hasStitch(weave, x, y, false)) petals += petal(x, y);
  const round = (by: number) => box(-by, -by, cols + 2 * by, rows + 2 * by);
  const layers: Layer[] = [
    { part: 'ground', path: framed ? round(FRAME.gap) : '', colour: GROUND },
    { part: 'cloth', path: tint, colour: colours.tint },
    { part: 'petals', path: petals, colour: colours.tint },
    { part: 'dots', path: dots.map((o) => circle(o.x, o.y, look.dot)).join(''), colour: dotColour },
    { part: 'stitches', path: thread, colour: colours.thread, stroke: look.thread, cap: look.cap },
    { part: 'frame', path: framed ? round(FRAME.gap + FRAME.width / 2) : '', colour: colours.ink, stroke: FRAME.width, cap: 'butt' },
  ];
  return {
    x: -pad,
    y: -pad,
    width: cols + 2 * pad,
    height: rows + 2 * pad,
    tint,
    thread,
    threadWidth: look.thread,
    cap: look.cap,
    dots,
    dotRadius: look.dot,
    dotColour,
    layers: layers.filter((layer) => layer.path !== ''),
  };
};
