/**
 * Pixel size of a PNG, GIF, JPEG or WebP from its header, as a browser shows it
 * (a JPEG's EXIF orientation 5–8 swaps width and height). Undefined when the
 * bytes are not a well-formed header of that type, so callers simply omit it.
 */
export interface ImageSize {
  width: number;
  height: number;
}

const MAX_SIDE = 65535 * 4;

function sized(width: number, height: number): ImageSize | undefined {
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE
    ? { width, height }
    : undefined;
}

function ascii(buf: Buffer, at: number, text: string): boolean {
  return buf.length >= at + text.length && buf.toString('latin1', at, at + text.length) === text;
}

function png(buf: Buffer): ImageSize | undefined {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || !ascii(buf, 12, 'IHDR')) return undefined;
  return sized(buf.readUInt32BE(16), buf.readUInt32BE(20));
}

function gif(buf: Buffer): ImageSize | undefined {
  if (buf.length < 10 || !(ascii(buf, 0, 'GIF87a') || ascii(buf, 0, 'GIF89a'))) return undefined;
  return sized(buf.readUInt16LE(6), buf.readUInt16LE(8));
}

function webp(buf: Buffer): ImageSize | undefined {
  if (buf.length < 25 || !ascii(buf, 0, 'RIFF') || !ascii(buf, 8, 'WEBP')) return undefined;
  if (ascii(buf, 12, 'VP8 ')) {
    // Lossy key frame: 3-byte frame tag, start code 9d 01 2a, then 14-bit sizes.
    if (buf.length < 30 || buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return undefined;
    return sized(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
  }
  if (ascii(buf, 12, 'VP8L')) {
    if (buf[20] !== 0x2f) return undefined;
    const bits = buf.readUInt32LE(21);
    return sized((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (ascii(buf, 12, 'VP8X')) {
    if (buf.length < 30) return undefined;
    return sized(buf.readUIntLE(24, 3) + 1, buf.readUIntLE(27, 3) + 1);
  }
  return undefined;
}

/** EXIF orientation (1–8) in an APP1 segment's body, or undefined. */
function exifOrientation(buf: Buffer, start: number, end: number): number | undefined {
  if (!ascii(buf, start, 'Exif\0\0')) return undefined;
  const tiff = start + 6;
  if (tiff + 8 > end) return undefined;
  const little = ascii(buf, tiff, 'II');
  if (!little && !ascii(buf, tiff, 'MM')) return undefined;
  const u16 = (at: number) => (little ? buf.readUInt16LE(at) : buf.readUInt16BE(at));
  const u32 = (at: number) => (little ? buf.readUInt32LE(at) : buf.readUInt32BE(at));
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return undefined;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return undefined;
    if (u16(entry) === 0x0112) return u16(entry + 8);
  }
  return undefined;
}

function jpeg(buf: Buffer): ImageSize | undefined {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return undefined;
  let orientation: number | undefined;
  let at = 2;
  while (at + 4 <= buf.length) {
    if (buf[at] !== 0xff) return undefined;
    const marker = buf[at + 1];
    if (marker === 0xff) { at += 1; continue; } // fill byte
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; } // no length
    if (marker === 0xd9 || marker === 0xda) return undefined; // image data before any frame header
    const length = buf.readUInt16BE(at + 2);
    if (length < 2 || at + 2 + length > buf.length) return undefined;
    if (marker === 0xe1 && orientation === undefined) orientation = exifOrientation(buf, at + 4, at + 2 + length);
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (length < 7) return undefined;
      const height = buf.readUInt16BE(at + 5);
      const width = buf.readUInt16BE(at + 7);
      return orientation !== undefined && orientation >= 5 && orientation <= 8 ? sized(height, width) : sized(width, height);
    }
    at += 2 + length;
  }
  return undefined;
}

export function imageSize(buf: Buffer, mimeType: string): ImageSize | undefined {
  switch (mimeType) {
    case 'image/png': return png(buf);
    case 'image/gif': return gif(buf);
    case 'image/jpeg': return jpeg(buf);
    case 'image/webp': return webp(buf);
    default: return undefined;
  }
}
