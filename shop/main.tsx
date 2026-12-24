import '@fontsource-variable/source-code-pro';
import '@fontsource-variable/source-sans-3';
import './shop.css';

import { StrictMode, useEffect, useMemo, useState } from 'react';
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
          <div className="names">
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

      <div className={`close ${order.style}`}>
        <Crop order={order} x={0.5} y={0.5} width={8} height={3} />
      </div>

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
