import '@fontsource-variable/source-code-pro';
import '@fontsource-variable/source-sans-3';
import './shop.css';

import { type CSSProperties, StrictMode, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { letterMarks } from '../src/codec/lettered.ts';
import { tidyName } from '../src/codec/names.ts';
import { stitches, weave } from '../src/codec/weave.ts';
import { drawing, type Layer, lookFor, STYLES, type StyleKey } from '../src/look/look.ts';
import { type Art, makeArt } from '../src/print/art.ts';
import { fromUrl, makeLetterer } from '../src/print/lettering.ts';
import { labSizes } from '../src/print/sizes.ts';
import { artOptions, blocker, LONGEST_NAME, type Order, PRICES, SHOP_SIZES, sizesOffered } from './order.ts';

const letter = makeLetterer(fromUrl(new URL('fonts', document.baseURI).href));

// The names stay in this tab. They never go in the web address, where they would
// end up in browser history, server logs and shared links.
const KEPT = 'hito-order';
const START: Order = { first: 'Sam', second: 'Tim', style: 'plain', size: '8x10' };
const kept = (): Order => {
  try {
    const was = JSON.parse(sessionStorage.getItem(KEPT) ?? '{}') as Partial<Order>;
    return {
      first: typeof was.first === 'string' ? was.first : START.first,
      second: typeof was.second === 'string' ? was.second : START.second,
      style: STYLES.find((s) => s.key === was.style)?.key ?? START.style,
      size: SHOP_SIZES.find((s) => s === was.size) ?? START.size,
    };
  } catch {
    return START;
  }
};

/** Inches across the wall. Every size hangs at the same scale. */
const WALL = 14.8;

type Drawn = { key: string; art: Art | null; failed: boolean };

/** The finished print. `ready` turns true once the letters are on it. */
const usePrint = (order: Order) => {
  const key = JSON.stringify(artOptions(order));
  const [drawn, setDrawn] = useState<Drawn>({ key: '', art: null, failed: false });
  useEffect(() => {
    let live = true;
    const options = JSON.parse(key) as ReturnType<typeof artOptions>;
    letter(options.first, options.second, { layout: 'lettered', rule: 'hito' })
      .then((names) => live && setDrawn({ key, art: makeArt({ ...options, names }), failed: false }))
      .catch((error: unknown) => {
        console.error(error);
        if (live) setDrawn({ key, art: makeArt({ ...options, names: false }), failed: true });
      });
    return () => {
      live = false;
    };
  }, [key]);
  return { ...drawn, ready: drawn.key === key && !drawn.failed };
};

type Cut = { order: Order; style?: StyleKey; x?: number; y?: number; width: number; height: number; only?: Layer['part'][] };

/** Part of the buyer's own pattern, measured in cells. */
const Crop = ({ order, style = order.style, x = 0, y = 0, width, height, only }: Cut) => {
  const layers = useMemo(
    () => drawing(weave(tidyName(order.first), tidyName(order.second), 'lettered', 'hito'), lookFor('hito', style)).layers,
    [order.first, order.second, style],
  );
  return (
    <svg viewBox={[x, y, width, height].join(' ')} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {layers
        .filter((l) => (only ? only.includes(l.part) : l.part !== 'frame'))
        .map((l) =>
          l.stroke === undefined ? (
            <path key={l.part} d={l.path} fill={l.colour} />
          ) : (
            <path key={l.part} d={l.path} fill="none" stroke={l.colour} strokeWidth={l.stroke} strokeLinecap={l.cap} />
          ),
        )}
    </svg>
  );
};

/** The first name's letters, each over the one line of stitches it starts. */
const LetterLines = ({ order }: { order: Order }) => {
  const [first, second] = [tidyName(order.first), tidyName(order.second)];
  const { across } = letterMarks(first, second, 'hito');
  const from = Math.min(...across.map((mark) => mark.at));
  const { colours } = lookFor('hito');
  const lines = stitches(weave(first, second, 'lettered', 'hito')).filter((s) => s.across && s.x < from + 6);
  return (
    <svg viewBox={`${String((Number.isFinite(from) ? from : 0) - 0.07)} -1.07 6.14 4.14`} aria-hidden="true">
      {across.map((mark) => (
        <text key={mark.at} x={mark.at + 0.5} y={-0.4} fontSize={0.72} textAnchor="middle" fill="currentColor">
          {mark.text}
        </text>
      ))}
      <path d={lines.map((s) => `M${String(s.x + 0.12)} ${String(s.y)}h.76`).join('')} stroke={colours.thread} strokeWidth={0.14} strokeLinecap="round" />
    </svg>
  );
};

/** Seconds between pulls, how long one takes, and the rest before the next stitch along. */
const PULL = { every: 2.2, slide: 4, rest: 4 };
/** A stitch and its thread, in cells. */
const STITCH = { long: 0.7, thick: 0.11 };
const ease = (n: number) => {
  const t = Math.min(1, Math.max(0, n));
  return t * t * (3 - 2 * t);
};

/**
 * A quiet strip of hitomezashi grown from the two names: vowels and consonants
 * set where each line of stitches starts, and the cloth changes tone across a
 * stitch. Now and then two lines side by side are pulled along by one stitch,
 * and the cloth between them changes. Every resting state is a true pattern.
 */
const Cloth = ({ first, second }: { first: string; second: string }) => {
  const box = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = box.current;
    const pen = canvas?.getContext('2d');
    if (!canvas || !pen) return;
    const { across, down } = letterMarks(tidyName(first), tidyName(second), 'hito');
    const starts = (marks: typeof across) => (marks.length > 0 ? marks.map((mark) => mark.on) : [false]);
    const [h, v] = [starts(across), starts(down)];
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let cell = 1;
    let filled: number[][] = [];
    let time = 0;

    const paint = () => {
      const [cols, rows] = [filled[0]?.length ?? 0, filled.length];
      // How far each line has been pulled, in stitches, and how far each strip has changed.
      const pulled = { row: new Map<number, number>(), col: new Map<number, number>() };
      const changed = { row: new Map<number, number>(), col: new Map<number, number>() };
      const life = 2 * PULL.slide + PULL.rest;
      for (let k = Math.max(1, Math.ceil((time - life) / PULL.every)); k * PULL.every <= time; k++) {
        const way = k % 3 === 0 ? 'row' : 'col';
        const at = (k * 7919) % (way === 'row' ? rows : cols);
        const age = time - k * PULL.every;
        const far = ease(age / PULL.slide) + ease((age - PULL.slide - PULL.rest) / PULL.slide);
        for (const line of [at, at + 1]) pulled[way].set(line, (pulled[way].get(line) ?? 0) + far);
        const was = changed[way].get(at) ?? 0;
        const now = 1 - Math.abs(1 - far);
        changed[way].set(at, was + now * (1 - 2 * was));
      }

      pen.setTransform(1, 0, 0, 1, 0, 0);
      pen.clearRect(0, 0, canvas.width, canvas.height);
      // Half a cell up and left, so no line of stitches sits on the edge.
      pen.translate(-Math.round(cell / 2), -Math.round(cell / 2));
      const colours = getComputedStyle(canvas);
      pen.fillStyle = colours.getPropertyValue('--fill');
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < cols; x++) {
          let tone = filled[y][x];
          for (const over of [changed.row.get(y), changed.col.get(x)]) if (over !== undefined) tone += over * (1 - 2 * tone);
          if (tone < 0.004) continue;
          pen.globalAlpha = tone;
          pen.fillRect(x * cell, y * cell, cell, cell);
        }

      pen.globalAlpha = 1;
      pen.strokeStyle = colours.color;
      pen.lineCap = 'round';
      pen.lineWidth = STITCH.thick * cell;
      pen.beginPath();
      const inset = (1 - STITCH.long + STITCH.thick) / 2;
      const line = (at: number, long: number, starts: boolean, far: number, across: boolean) => {
        for (let i = (starts ? 0 : 1) + (far % 2) - 2; i < long; i += 2) {
          const [from, to, side] = [(i + inset) * cell, (i + 1 - inset) * cell, at * cell];
          pen.moveTo(across ? from : side, across ? side : from);
          pen.lineTo(across ? to : side, across ? side : to);
        }
      };
      for (let y = 0; y <= rows; y++) line(y, cols, v[y % v.length], pulled.row.get(y) ?? 0, true);
      for (let x = 0; x <= cols; x++) line(x, rows, h[x % h.length], pulled.col.get(x) ?? 0, false);
      pen.stroke();
    };

    const fit = () => {
      const dots = Math.min(2, devicePixelRatio);
      canvas.width = Math.round(canvas.clientWidth * dots);
      canvas.height = Math.round(canvas.clientHeight * dots);
      // Whole pixels, so no hairlines show between cells.
      cell = Math.max(1, Math.round(canvas.height / 7));
      const cols = Math.ceil(canvas.width / cell) + 1;
      filled = Array.from({ length: Math.ceil(canvas.height / cell) + 1 }, () => Array.from({ length: cols }, () => 0));
      let top = false;
      for (let x = 0; x < cols; x++) {
        if (x > 0 && h[x % h.length]) top = !top;
        let on = top;
        for (let y = 0; y < filled.length; y++) {
          if (y > 0 && v[y % v.length] === (x % 2 === 0)) on = !on;
          filled[y][x] = on ? 1 : 0;
        }
      }
      paint();
    };
    const size = new ResizeObserver(fit);
    size.observe(canvas);

    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      time += Math.min(0.1, (now - last) / 1000);
      last = now;
      paint();
      frame = requestAnimationFrame(tick);
    };
    const watch = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(frame);
      if (!entry.isIntersecting || still) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    });
    watch.observe(canvas);
    return () => {
      size.disconnect();
      watch.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [first, second]);
  return <canvas ref={box} className="cloth" aria-hidden="true" />;
};

/** Letters' worth of room a name takes in its box. Chinese, Japanese and Korean letters are wider. */
const roomFor = (name: string) =>
  Array.from(name).reduce((sum, c) => sum + (/[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Hang}]/u.test(c) ? 1.7 : 1), 0);

const spoken = (size: string) => size.replace('x', ' × ');

const Shop = () => {
  const [order, setOrder] = useState(kept);
  const [tried, setTried] = useState(false);
  const change = (part: Partial<Order>) => {
    setTried(false);
    setOrder((was) => ({ ...was, ...part }));
  };
  useEffect(() => {
    try {
      sessionStorage.setItem(KEPT, JSON.stringify(order));
    } catch {
      // Private windows can refuse. The page works without it.
    }
  }, [order]);

  const { art, failed, ready } = usePrint(order);
  const offered = sizesOffered(order);
  const first = tidyName(order.first);
  const second = tidyName(order.second);
  const problem =
    blocker(order) ??
    (failed
      ? 'The letters could not be drawn, so this print can’t be bought yet. Check your connection and try again.'
      : ready && art && art.missing.length > 0
        ? `We can’t print this character: ${art.missing.join(' ')}`
        : ready && art && art.problems.length > 0
          ? 'These names are too long for this size. Try the bigger one.'
          : null);
  const price = `$${String(PRICES[order.size])}`;

  const name = (key: 'first' | 'second', label: string) => (
    <label>
      {label}
      <input
        id={key}
        type="text"
        value={order[key]}
        style={{ '--letters': Math.max(1, roomFor(order[key])) } as CSSProperties}
        maxLength={LONGEST_NAME}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => change({ [key]: e.target.value })}
      />
    </label>
  );

  return (
    <>
      <header>
        <b>Hito</b>
        <p>Test shop. Nothing is for sale yet, and prices are placeholders.</p>
      </header>
      <main>
        <div className="wall">
          <div className="room">
            {art && (
              <div
                id="print"
                className="paper"
                role="img"
                aria-label={`Stitch pattern print for ${first || 'a blank name'} and ${second || 'a blank name'}`}
                data-ready={ready}
                style={{ width: `${String((100 * art.width) / WALL)}%` }}
                // Our own drawing: numbers, colours and outlines. Typed text never goes in as text.
                dangerouslySetInnerHTML={{ __html: art.svg }}
              />
            )}
          </div>
          {art && <p className="size">{`${String(art.width)} × ${String(art.height)} in, unframed`}</p>}
        </div>

        <form onSubmit={(e) => { e.preventDefault(); if (!problem && ready) setTried(true); }}>
          <h1>Your two names, in stitches</h1>
          <p>A print drawn from the letters of two names. Change one letter and the print changes.</p>
          <div className={`names${Math.max(roomFor(order.first), roomFor(order.second)) > 14 ? ' long' : ''}`}>
            {name('first', 'Across the top')}
            {name('second', 'Down the side')}
          </div>
          <fieldset className="styles">
            <legend>Style</legend>
            {STYLES.map(({ key, label }) => (
              <label key={key}>
                <input type="radio" name="style" id={`style-${key}`} checked={order.style === key} onChange={() => change({ style: key })} />
                <i><Crop order={order} style={key} x={-0.07} y={-0.07} width={3.14} height={3.14} /></i>
                <span>{label}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="sizes">
            <legend>Size</legend>
            {SHOP_SIZES.map((size) => (
              <label key={size}>
                <input
                  type="radio"
                  name="size"
                  id={`size-${size}`}
                  checked={order.size === size}
                  disabled={!offered.includes(size) && order.size !== size}
                  onChange={() => change({ size })}
                />
                <span>
                  <b>{spoken(size)} in</b> ${PRICES[size]}
                </span>
              </label>
            ))}
          </fieldset>
          <div className="buy">
            {!problem && (
              <p id="check">
                Check the spelling. It prints as <b dir="auto">{first}</b> and <b dir="auto">{second}</b>.
              </p>
            )}
            <button type="submit" id="buy" disabled={problem !== null || !ready}>
              Buy this print <span>{price}</span>
            </button>
            <p aria-live="polite" className={problem ? 'problem' : ''} id="note">
              {problem ??
                (tried
                  ? 'Checkout isn’t connected yet. Nothing was ordered or charged.'
                  : 'Shipping is included.')}
            </p>
          </div>
        </form>
      </main>

      <Cloth first={order.first} second={order.second} />

      <section>
        <h2>How to read your print</h2>
        <div className="how">
          <div>
            <LetterLines order={order} />
            <h3>Letters start the lines</h3>
            <p>Each letter sits over one line of stitches. A vowel starts its line with a stitch, and a consonant starts with a gap.</p>
          </div>
          <div>
            <Crop order={order} x={-0.07} y={-1.07} width={6.14} height={4.14} only={['stitches']} />
            <h3>The lines make the pattern</h3>
            <p>Where the two names cross, the lines join into steps, crosses and boxes. Then the pattern repeats.</p>
          </div>
          <div>
            <Crop order={order} x={-0.07} y={-1.07} width={6.14} height={4.14} only={['dots']} />
            <h3>The dots spell the names</h3>
            <p>Sam &amp; Tim and Sam &amp; Tom have the same stitches. Their dots are different, so every pair gets its own print.</p>
          </div>
        </div>
        <p className="fine">
          The stitches are printed, not sewn. The pattern comes from hitomezashi, a Japanese running stitch. Sizes are{' '}
          {SHOP_SIZES.map((size) => `${String(labSizes[size].width)} by ${String(labSizes[size].height)}`).join(' and ')} inches,
          and the paper turns sideways when a pattern is wider than it is tall.
        </p>
      </section>
    </>
  );
};

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <Shop />
  </StrictMode>,
);
