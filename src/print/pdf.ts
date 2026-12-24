// Writes a print as a one-page vector PDF. It is written by hand because it
// needs only lines, fills and page boxes: no fonts and no pictures.
import type { Art } from './art.ts';
import { srgbProfile } from './color.ts';
import type { Step } from './lettering.ts';

const PT = 72;
const num = (n: number) => String(Number(n.toFixed(4)));

/** PDF path operators, in inches. Quadratic curves become the same curve as cubics. */
const path = (steps: Step[]) => {
  let x = 0;
  let y = 0;
  const out: string[] = [];
  for (const [type, ...n] of steps) {
    if (type === 'Z') {
      out.push('h');
      continue;
    }
    let points = n;
    if (type === 'Q') {
      const [cx, cy, ex, ey] = n;
      points = [x + (2 / 3) * (cx - x), y + (2 / 3) * (cy - y), ex + (2 / 3) * (cx - ex), ey + (2 / 3) * (cy - ey), ex, ey];
    }
    const operator = { M: 'm', L: 'l', Q: 'c', C: 'c' }[type];
    if (!operator) throw new Error(`Unknown drawing step ${type}.`);
    out.push(`${points.map((v) => num(v * PT)).join(' ')} ${operator}`);
    [x, y] = points.slice(-2);
  }
  return out.join('\n');
};

const rgb = (hex: string) =>
  [1, 3, 5].map((i) => num(Number.parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');

/**
 * The page is the trim size. With bleed the page is larger, and TrimBox marks
 * where to cut. Refuses a print whose names have characters no font can draw.
 */
export const toPdf = (art: Art): Uint8Array => {
  if (art.missing.length > 0) throw new Error(`No font has these characters: ${art.missing.join(' ')}`);
  const b = art.bleed * PT;
  const w = art.width * PT;
  const h = art.height * PT;
  const full = `[0 0 ${num(w + 2 * b)} ${num(h + 2 * b)}]`;
  const trim = `[${num(b)} ${num(b)} ${num(b + w)} ${num(b + h)}]`;
  const { drawn } = art;
  const box = [drawn.box.x, drawn.box.y, drawn.box.width, drawn.box.height].map((n) => num(n * PT)).join(' ');

  const content = [
    `${rgb(art.colours.paper)} rg 0 0 ${num(w + 2 * b)} ${num(h + 2 * b)} re f`,
    // From here y points down, from the top left trim corner.
    `1 0 0 -1 ${num(b)} ${num(b + h)} cm`,
    // The cloth ends at a clean cut, so nothing is drawn past its box.
    `q ${box} re W n`,
    ...(drawn.tint.length > 0 ? [`${rgb(art.colours.tint)} rg`, path(drawn.tint), 'f'] : []),
    ...(drawn.dots.length > 0 ? [`${rgb(drawn.dotColour)} rg`, path(drawn.dots), 'f'] : []),
    `${rgb(art.colours.thread)} RG ${num(drawn.stitchWidth * PT)} w ${drawn.cap === 'round' ? '1' : '0'} J`,
    path(drawn.stitches),
    'S Q',
    ...(drawn.names.length > 0 ? [`${rgb(drawn.inks.names)} rg`, path(drawn.names), 'f'] : []),
    ...(drawn.pale.length > 0 ? [`${rgb(drawn.inks.pale)} rg`, path(drawn.pale), 'f'] : []),
  ].join('\n');

  const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const stream = (dict: string, data: Uint8Array) => [
    bytes(`<< ${dict}/Length ${String(data.length)} >>\nstream\n`),
    data,
    bytes('\nendstream'),
  ];
  const objects: Uint8Array[][] = [
    [bytes('<< /Type /Catalog /Pages 2 0 R >>')],
    [bytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')],
    [
      bytes(
        `<< /Type /Page /Parent 2 0 R /MediaBox ${full} /CropBox ${full} /BleedBox ${full} /TrimBox ${trim} ` +
          '/Resources << /ColorSpace << /DefaultRGB [/ICCBased 5 0 R] >> >> /Contents 4 0 R >>',
      ),
    ],
    stream('', bytes(content)),
    stream('/N 3 /Alternate /DeviceRGB ', srgbProfile()),
    [bytes('<< /Title (Hito print) /Creator (Hito) >>')],
  ];

  const parts: Uint8Array[] = [];
  let length = 0;
  const add = (data: Uint8Array) => {
    parts.push(data);
    length += data.length;
  };
  add(bytes('%PDF-1.6\n%\xe2\xe3\xcf\xd3\n'));
  const at = objects.map((object, i) => {
    const start = length;
    add(bytes(`${String(i + 1)} 0 obj\n`));
    object.forEach(add);
    add(bytes('\nendobj\n'));
    return start;
  });
  const table = length;
  add(
    bytes(
      `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}` +
        `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${String(table)}\n%%EOF\n`,
    ),
  );
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};
