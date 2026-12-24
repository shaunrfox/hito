// Says what the colours mean. A lab that prints in Adobe RGB reads the profile
// inside the file and converts from it. The colours here are sRGB, so the files
// are tagged sRGB. Converting them ourselves would add a step and gain nothing:
// every colour used is inside both.

/** A standard sRGB colour profile (ICC version 2), built from the published numbers. */
export const srgbProfile = (() => {
  let made: Uint8Array | undefined;
  return () => (made ??= build());
})();

const build = () => {
  const text = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const u16 = (n: number) => [(n >>> 8) & 255, n & 255];
  const xyz = (...v: number[]) => v.flatMap((n) => u32(Math.round(n * 65536)));
  const zeros = (n: number) => new Array<number>(n).fill(0);

  const name = 'sRGB';
  const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const curve = [...text('curv'), ...zeros(4), ...u32(1024)];
  for (let i = 0; i < 1024; i++) curve.push(...u16(Math.round(linear(i / 1023) * 65535)));

  const tags: [string, number[]][] = [
    ['desc', [...text('desc'), ...zeros(4), ...u32(name.length + 1), ...text(name), 0, ...zeros(8 + 3 + 67)]],
    ['cprt', [...text('text'), ...zeros(4), ...text('Public domain'), 0]],
    ['wtpt', [...text('XYZ '), ...zeros(4), ...xyz(0.9642, 1, 0.82491)]],
    // The sRGB primaries, adapted to the D50 light that profiles use.
    ['rXYZ', [...text('XYZ '), ...zeros(4), ...xyz(0.43607, 0.2225, 0.01393)]],
    ['gXYZ', [...text('XYZ '), ...zeros(4), ...xyz(0.38515, 0.71688, 0.09708)]],
    ['bXYZ', [...text('XYZ '), ...zeros(4), ...xyz(0.14307, 0.06061, 0.7141)]],
    ['rTRC', curve],
    ['gTRC', curve],
    ['bTRC', curve],
  ];

  const table: number[] = [...u32(tags.length)];
  const body: number[] = [];
  const start = 128 + 4 + tags.length * 12;
  const placed = new Map<number[], number>();
  for (const [tag, data] of tags) {
    let at = placed.get(data);
    if (at === undefined) {
      while (body.length % 4 !== 0) body.push(0);
      at = start + body.length;
      placed.set(data, at);
      body.push(...data);
    }
    table.push(...text(tag), ...u32(at), ...u32(data.length));
  }
  while (body.length % 4 !== 0) body.push(0);

  const header = [
    ...u32(start + body.length),
    ...zeros(4),
    ...u32(0x02100000),
    ...text('mntrRGB XYZ '),
    ...[2026, 1, 1, 0, 0, 0].flatMap(u16),
    ...text('acsp'),
    ...zeros(28),
    ...xyz(0.9642, 1, 0.82491),
    ...zeros(48),
  ];
  return new Uint8Array([...header, ...table, ...body]);
};

const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const crc = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
};

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(ascii(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
  return out;
};

/** Puts the sRGB profile and the dots per inch into a PNG, in place of any it has. */
export const tagPng = async (png: Uint8Array, dpi: number): Promise<Uint8Array> => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (view.getUint32(0) !== 0x89504e47) throw new Error('Not a PNG.');
  const squeezed = new Blob([srgbProfile() as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  const profile = new Uint8Array(await new Response(squeezed).arrayBuffer());
  const size = new Uint8Array(9);
  const sizeView = new DataView(size.buffer);
  sizeView.setUint32(0, Math.round(dpi / 0.0254));
  sizeView.setUint32(4, Math.round(dpi / 0.0254));
  size[8] = 1;

  const parts = [png.subarray(0, 8)];
  for (let at = 8; at < png.length; ) {
    const end = at + 12 + view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    if (!['iCCP', 'sRGB', 'gAMA', 'cHRM', 'pHYs'].includes(type)) parts.push(png.subarray(at, end));
    if (type === 'IHDR')
      parts.push(chunk('iCCP', join([ascii('sRGB\0\0'), profile])), chunk('pHYs', size));
    at = end;
  }
  return join(parts);
};

/** The same for a JPEG. */
export const tagJpeg = (jpeg: Uint8Array, dpi: number): Uint8Array => {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('Not a JPEG.');
  const segment = (marker: number, data: Uint8Array) =>
    join([new Uint8Array([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255]), data]);
  const jfif = join([ascii('JFIF\0'), new Uint8Array([1, 1, 1, dpi >> 8, dpi & 255, dpi >> 8, dpi & 255, 0, 0])]);
  const parts = [
    jpeg.subarray(0, 2),
    segment(0xe0, jfif),
    segment(0xe2, join([ascii('ICC_PROFILE\0'), new Uint8Array([1, 1]), srgbProfile()])),
  ];
  // Copy the rest, without its own JFIF header or profile. Pixels start at SOS (da).
  let at = 2;
  while (jpeg[at + 1] !== 0xda) {
    const end = at + 2 + ((jpeg[at + 2] << 8) | jpeg[at + 3]);
    if (jpeg[at + 1] !== 0xe0 && jpeg[at + 1] !== 0xe2) parts.push(jpeg.subarray(at, end));
    at = end;
  }
  parts.push(jpeg.subarray(at));
  return join(parts);
};
