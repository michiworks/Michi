import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { imageSize } from '../src/core/imageSize';
import { resolveShowImage } from '../src/core/showImage';

const u16be = (n: number) => Buffer.from([n >> 8, n & 0xff]);
const u16le = (n: number) => Buffer.from([n & 0xff, n >> 8]);
const u24le = (n: number) => Buffer.from([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff]);
const u32be = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u32le = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const txt = (s: string) => Buffer.from(s, 'latin1');

function png(width: number, height: number): Buffer {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), u32be(13), txt('IHDR'), u32be(width), u32be(height), Buffer.from([8, 6, 0, 0, 0])]);
}

function jpegSegment(marker: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0xff, marker]), u16be(body.length + 2), body]);
}

function exif(orientation: number): Buffer {
  // "Exif\0\0", little-endian TIFF header, IFD0 with one entry: 0x0112 SHORT 1 = orientation.
  const tiff = Buffer.concat([txt('II'), u16le(42), u32le(8), u16le(1), u16le(0x0112), u16le(3), u32le(1), u16le(orientation), u16le(0), u32le(0)]);
  return jpegSegment(0xe1, Buffer.concat([txt('Exif\0\0'), tiff]));
}

function jpeg(width: number, height: number, ...before: Buffer[]): Buffer {
  const sof = jpegSegment(0xc0, Buffer.concat([Buffer.from([8]), u16be(height), u16be(width), Buffer.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])]));
  return Buffer.concat([Buffer.from([0xff, 0xd8]), jpegSegment(0xe0, txt('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')), ...before, sof, Buffer.from([0xff, 0xd9])]);
}

function webp(chunk: string, body: Buffer): Buffer {
  const payload = Buffer.concat([txt('WEBP'), txt(chunk), u32le(body.length), body]);
  return Buffer.concat([txt('RIFF'), u32le(payload.length), payload]);
}

test('reads the pixel size of a PNG, GIF, JPEG and each WebP kind', () => {
  assert.deepEqual(imageSize(png(1392, 186), 'image/png'), { width: 1392, height: 186 });
  assert.deepEqual(imageSize(Buffer.concat([txt('GIF89a'), u16le(320), u16le(240), Buffer.alloc(4)]), 'image/gif'), { width: 320, height: 240 });
  assert.deepEqual(imageSize(jpeg(800, 600), 'image/jpeg'), { width: 800, height: 600 });
  const vp8 = Buffer.concat([Buffer.from([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a]), u16le(640), u16le(480), Buffer.alloc(4)]);
  assert.deepEqual(imageSize(webp('VP8 ', vp8), 'image/webp'), { width: 640, height: 480 });
  const vp8l = Buffer.concat([Buffer.from([0x2f]), u32le((99) | (49 << 14)), Buffer.alloc(4)]);
  assert.deepEqual(imageSize(webp('VP8L', vp8l), 'image/webp'), { width: 100, height: 50 });
  const vp8x = Buffer.concat([Buffer.alloc(4), u24le(1919), u24le(1079), Buffer.alloc(4)]);
  assert.deepEqual(imageSize(webp('VP8X', vp8x), 'image/webp'), { width: 1920, height: 1080 });
});

test('a JPEG turned by its EXIF orientation reports the size a browser shows', () => {
  assert.deepEqual(imageSize(jpeg(4032, 3024, exif(6)), 'image/jpeg'), { width: 3024, height: 4032 });
  assert.deepEqual(imageSize(jpeg(4032, 3024, exif(3)), 'image/jpeg'), { width: 4032, height: 3024 });
});

test('a header that does not read gives no size', () => {
  assert.equal(imageSize(png(1392, 186).subarray(0, 20), 'image/png'), undefined);
  assert.equal(imageSize(png(0, 186), 'image/png'), undefined);
  assert.equal(imageSize(png(1392, 186), 'image/jpeg'), undefined);
  assert.equal(imageSize(Buffer.concat([Buffer.from([0xff, 0xd8]), jpegSegment(0xda, Buffer.alloc(4))]), 'image/jpeg'), undefined);
  assert.equal(imageSize(Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png'), undefined);
});

test('show_image returns the picture size with its path when the header reads', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'showimg-size-'));
  fs.writeFileSync(path.join(cwd, 'wide.png'), png(1392, 186));
  assert.deepEqual(resolveShowImage(cwd, 'wide.png'), { ok: true, relPath: 'wide.png', mimeType: 'image/png', size: 29, width: 1392, height: 186 });
});
