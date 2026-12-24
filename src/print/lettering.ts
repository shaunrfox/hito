// Sets names in any script as plain outlines, so a print lab needs no fonts.
//
// HarfBuzz (harfbuzzjs, MIT) joins Arabic letters, stacks Hindi conjuncts and
// places Thai marks. bidi-js (MIT) puts right-to-left names in reading order.
// The fonts are Source Code Pro and Noto, all under the SIL Open Font License
// 1.1, from the @fontsource-variable packages. A letter that no font here has
// is reported in `missing`. It never prints as an empty box.
import type { Font } from 'harfbuzzjs';

import { letterMarks, type Mark } from '../codec/lettered.ts';
import type { Layout, Rule } from '../codec/weave.ts';

/**
 * Reads a file of the @fontsource-variable packages, such as
 * `noto-sans-thai/unicode.json`. In a browser, `fromUrl` does it.
 */
export type ReadFont = (path: string) => Promise<Uint8Array>;

export const fromUrl =
  (base: string): ReadFont =>
  async (path) => {
    const response = await fetch(`${base.replace(/\/$/, '')}/${path}`);
    if (!response.ok) throw new Error(`Font file ${path} did not load (${String(response.status)}).`);
    return new Uint8Array(await response.arrayBuffer());
  };

/** One drawing step: M x y, L x y, Q cx cy x y, C ax ay bx by x y, or Z. */
export type Step = [type: string, ...points: number[]];

/** A line of names as outlines. Units are ems, `y` points down, the baseline is 0. */
export type Line = { text: string; width: number; steps: Step[] };

/** One letter on the pattern's edge, over line `at`. `dark` when its line starts with a stitch. */
export type EdgeLetter = Line & { at: number; dark: boolean };

export type Lettering = {
  /** Letters along the top and down the left side, for the lettered layout. */
  edges: { across: EdgeLetter[]; down: EdgeLetter[] } | null;
  /** Both names on one line. Null when both are blank. */
  one: Line | null;
  /** The same on two lines, for long names. */
  two: Line[];
  /** Characters no font has. Do not print while there are any. */
  missing: string[];
  /** Font families used, for the record. */
  fonts: string[];
};

/** How names with Chinese characters are drawn. Styles differ a little by country. */
export type HanStyle = 'jp' | 'sc' | 'tc' | 'kr';

const WEIGHT = 600;
/** Extra space between letters, in ems. Never inside joined-up scripts. */
const TRACKING = 0.06;
const TRACKED = /^(source-code-pro|noto-sans|noto-sans-(jp|sc|tc|kr|hebrew|georgian|armenian))$/;

const SCRIPTS: [family: string, script: RegExp][] = (
  [
    ['arabic', 'Arabic'],
    ['hebrew', 'Hebrew'],
    ['devanagari', 'Devanagari'],
    ['bengali', 'Bengali'],
    ['gujarati', 'Gujarati'],
    ['gurmukhi', 'Gurmukhi'],
    ['tamil', 'Tamil'],
    ['telugu', 'Telugu'],
    ['kannada', 'Kannada'],
    ['malayalam', 'Malayalam'],
    ['sinhala', 'Sinhala'],
    ['oriya', 'Oriya'],
    ['thai', 'Thai'],
    ['lao', 'Lao'],
    ['khmer', 'Khmer'],
    ['myanmar', 'Myanmar'],
    ['ethiopic', 'Ethiopic'],
    ['georgian', 'Georgian'],
    ['armenian', 'Armenian'],
    ['thaana', 'Thaana'],
    ['syriac', 'Syriac'],
  ] as const
).map(([family, script]) => [`noto-sans-${family}`, new RegExp(`\\p{Script_Extensions=${script}}`, 'u')]);

const HAN = /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}\uFF00-\uFFEF]/u;
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;
const EMOJI_FIRST = /\p{Emoji_Presentation}|\p{Regional_Indicator}|\uFE0F|\u20E3/u;
/** Characters that only steer their neighbours and have no shape of their own. */
const SILENT = /^[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]$/u;

// The old national character sets tell simplified from traditional Chinese.
const charset = (label: string, leads: [number, number], trails: [number, number][]) => {
  const decoder = new TextDecoder(label);
  const out = new Set<string>();
  for (let a = leads[0]; a <= leads[1]; a++)
    for (const [from, to] of trails)
      for (let b = from; b <= to; b++) out.add(decoder.decode(new Uint8Array([a, b])));
  return out;
};
let simplified: Set<string> | undefined;
let traditional: Set<string> | undefined;

/** Best guess from both names together. `大翔` alone could be anyone's, so callers may set it. */
export const guessHan = (text: string): HanStyle => {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'jp';
  if (/\p{Script=Hangul}/u.test(text)) return 'kr';
  const han = text.match(/\p{Script=Han}/gu) ?? [];
  simplified ??= charset('gbk', [0xb0, 0xf7], [[0xa1, 0xfe]]);
  if (han.every((c) => simplified?.has(c))) return 'sc';
  traditional ??= charset('big5', [0xa4, 0xf9], [[0x40, 0x7e], [0xa1, 0xfe]]);
  return han.every((c) => traditional?.has(c)) ? 'tc' : 'jp';
};

/** Font families worth trying for one written letter, best first. */
const familiesFor = (cluster: string, han: HanStyle) => {
  const out: string[] = [];
  if (EMOJI_FIRST.test(cluster)) out.push('noto-emoji');
  for (const [family, script] of SCRIPTS) if (script.test(cluster)) out.push(family);
  if (HAN.test(cluster)) for (const style of new Set([han, 'jp', 'sc', 'tc', 'kr'])) out.push(`noto-sans-${style}`);
  out.push('source-code-pro', 'noto-sans', 'noto-sans-symbols');
  if (EMOJI.test(cluster)) out.push('noto-emoji');
  return [...new Set(out)];
};

type Part = { file: string; ranges: [number, number][] };
type Face = { family: string; font: Font };

const parts = async (read: ReadFont, family: string): Promise<Part[]> => {
  const table = JSON.parse(new TextDecoder().decode(await read(`${family}/unicode.json`))) as Record<string, string>;
  return Object.entries(table).map(([subset, text]) => ({
    file: `${family}/files/${family}-${subset.replace(/[[\]]/g, '')}-wght-normal.woff2`,
    ranges: text.split(',').map((range) => {
      const [from, to = from] = range.replace(/U\+/i, '').split('-');
      return [Number.parseInt(from, 16), Number.parseInt(to, 16)];
    }),
  }));
};

/** Opens fonts on demand and keeps them, so make one and use it for many prints. */
export const makeLetterer = (read: ReadFont) => {
  const families = new Map<string, Promise<Part[]>>();
  const faces = new Map<string, Promise<Face>>();
  const once = <T>(cache: Map<string, Promise<T>>, key: string, make: () => Promise<T>) => {
    let found = cache.get(key);
    if (!found) {
      found = make();
      cache.set(key, found);
      // A lost connection should not spoil the next try.
      found.catch(() => cache.delete(key));
    }
    return found;
  };

  const engine = Promise.all([import('harfbuzzjs'), import('bidi-js'), import('woff2-encoder/decompress')]);
  engine.catch(() => undefined);

  const openFace = (family: string, file: string) =>
    once(faces, file, async () => {
      const [hb, , woff2] = await engine;
      const bytes = await woff2.default(await read(file));
      const font = new hb.Font(new hb.Face(new hb.Blob(new Uint8Array(bytes).buffer)));
      const upem = font.face.upem;
      font.setScale(upem, upem);
      font.setVariations([new hb.Variation('wght', WEIGHT)]);
      return { family, font };
    });

  /** Sets single letters for the edges of a lettered print, or a caption for the rest. */
  return async (
    first: string,
    second: string,
    options: { layout: Layout; rule?: Rule; han?: HanStyle },
  ): Promise<Lettering> => {
    const [hb, bidiFactory] = await engine;
    const bidi = bidiFactory.default();
    const names = [first, second].map((name) => name.normalize('NFC')).filter((name) => name.trim() !== '');
    const han = options.han ?? guessHan(names.join(''));
    const missing = new Set<string>();
    const fonts = new Set<string>();

    const shape = (text: string, { font }: Face, rtl: boolean) => {
      const buffer = new hb.Buffer();
      buffer.addText(text);
      buffer.guessSegmentProperties();
      buffer.setDirection(rtl ? hb.Direction.RTL : hb.Direction.LTR);
      buffer.setFlags(hb.BufferFlag.DO_NOT_INSERT_DOTTED_CIRCLE);
      hb.shape(font, buffer);
      const at = buffer.getGlyphPositions();
      return buffer.getGlyphInfos().map((glyph, i) => ({ ...glyph, ...at[i] }));
    };

    /** The first font that truly has every glyph for this letter. */
    const faceFor = async (cluster: string): Promise<Face | null> => {
      const codes = Array.from(cluster)
        .filter((c) => !SILENT.test(c))
        .map((c) => c.codePointAt(0) as number);
      if (codes.length === 0) return null;
      for (const family of familiesFor(cluster, han)) {
        for (const part of await once(families, family, () => parts(read, family))) {
          if (!codes.every((c) => part.ranges.some(([from, to]) => c >= from && c <= to))) continue;
          const face = await openFace(family, part.file);
          if (shape(cluster, face, false).every((glyph) => glyph.codepoint !== 0)) return face;
        }
      }
      missing.add(cluster);
      return null;
    };

    const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' });
    const strong = /[\p{L}\p{N}]/u;
    const rtlBase = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}]/u.test(
      names.join('').match(strong)?.[0] ?? '',
    );

    /** `pieces` are names and joiners. Each name keeps its own reading direction. */
    const setLine = async (pieces: { text: string; name: boolean }[]): Promise<Line> => {
      const text = pieces.map((p) => (p.name ? `\u2068${p.text}\u2069` : p.text)).join('');
      const { levels } = bidi.getEmbeddingLevels(text, rtlBase ? 'rtl' : 'ltr');

      // Runs of one font and one direction, in typed order.
      const runs: { text: string; face: Face; level: number }[] = [];
      for (const { segment, index } of segmenter.segment(text)) {
        const face = await faceFor(segment);
        if (!face) continue;
        fonts.add(face.family);
        const level = levels[index];
        const last = runs.at(-1);
        if (last && last.face === face && last.level === level) last.text += segment;
        else runs.push({ text: segment, face, level });
      }
      // Unicode's rule L2: turn round every stretch at each level, highest first.
      for (let level = Math.max(0, ...runs.map((r) => r.level)); level > 0; level--)
        for (let from = 0; from < runs.length; from++) {
          let to = from;
          while (to < runs.length && runs[to].level >= level) to++;
          if (to > from) runs.splice(from, to - from, ...runs.slice(from, to).reverse());
          from = to;
        }

      const steps: Step[] = [];
      let pen = 0;
      let trail = 0;
      for (const run of runs) {
        const { font, family } = run.face;
        const em = font.face.upem;
        const glyphs = shape(run.text, run.face, run.level % 2 === 1);
        const tracked = TRACKED.test(family);
        glyphs.forEach((glyph, i) => {
          if (glyph.codepoint === 0) missing.add(run.text);
          else
            for (const { type, values } of font.glyphToJson(glyph.codepoint))
              steps.push([
                type,
                ...values.map((n, k) =>
                  k % 2 === 0 ? pen + (glyph.xOffset + n) / em : -(glyph.yOffset + n) / em,
                ),
              ]);
          pen += glyph.xAdvance / em;
          trail = 0;
          if (tracked && glyphs[i + 1]?.cluster !== glyph.cluster) {
            pen += TRACKING;
            trail = TRACKING;
          }
        });
      }
      return { text: pieces.map((p) => p.text).join(''), width: Math.max(0, pen - trail), steps };
    };

    if (options.layout === 'lettered') {
      const marks = letterMarks(first, second, options.rule ?? 'running');
      const seen = new Map<string, Line>();
      const set = async (side: Mark[]) => {
        const out: EdgeLetter[] = [];
        for (const { text, at, on } of side) {
          // Names repeat along the edge, so each letter is set once.
          const line = seen.get(text) ?? (await setLine([{ text, name: true }]));
          seen.set(text, line);
          out.push({ ...line, at, dark: on });
        }
        return out;
      };
      const edges = { across: await set(marks.across), down: await set(marks.down) };
      return { edges, one: null, two: [], missing: [...missing], fonts: [...fonts] };
    }

    if (names.length === 0) return { edges: null, one: null, two: [], missing: [], fonts: [] };
    const [a, b] = names.map((text) => ({ text, name: true }));
    const one = await setLine(b ? [a, { text: ' & ', name: false }, b] : [a]);
    const two = b ? [await setLine([a, { text: ' &', name: false }]), await setLine([b])] : [one];
    return { edges: null, one, two, missing: [...missing], fonts: [...fonts] };
  };
};
