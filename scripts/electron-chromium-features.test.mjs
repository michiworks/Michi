import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeFeatureList, michiDisabledFeatures } from '../electron/dist/chromiumFeatures.js';

// Chromium 156 (Electron 45) names of vsync-aligned presentation.
const VSYNC = ['VSyncAlignedPresentation', 'VSyncAlignedPresentationForScrolling'];

test('turns off vsync-aligned presentation on macOS only', () => {
  assert.deepEqual(michiDisabledFeatures('darwin', {}), VSYNC);
  assert.deepEqual(michiDisabledFeatures('win32', {}), []);
  assert.deepEqual(michiDisabledFeatures('linux', {}), []);
});

test('MICHI_KEEP_VSYNC_PRESENTATION=1 keeps Chromium default for comparison', () => {
  assert.deepEqual(michiDisabledFeatures('darwin', { MICHI_KEEP_VSYNC_PRESENTATION: '1' }), []);
  assert.deepEqual(michiDisabledFeatures('darwin', { MICHI_KEEP_VSYNC_PRESENTATION: '0' }), VSYNC);
});

// Chromium 156 removed ANGLE's OpenGL backend on macOS: turning off Skia
// Graphite there crashes the GPU process until GPU acceleration is disabled.
test('never turns off Skia Graphite or the ANGLE Metal backend', () => {
  for (const env of [{}, { MICHI_NO_VIBRANCY: '1' }, { MICHI_KEEP_ANGLE_METAL: '0' }]) {
    const features = michiDisabledFeatures('darwin', env);
    assert.ok(!features.includes('SkiaGraphite'), JSON.stringify(env));
    assert.ok(!features.includes('DefaultANGLEMetal'), JSON.stringify(env));
  }
});

test('merges into an existing --disable-features value without duplicates', () => {
  assert.equal(mergeFeatureList('', ['A']), 'A');
  assert.equal(mergeFeatureList('Foo,Bar', ['A']), 'Foo,Bar,A');
  assert.equal(mergeFeatureList(' Foo , A ,', ['A', 'B']), 'Foo,A,B');
});
