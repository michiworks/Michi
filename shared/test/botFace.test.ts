import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { chooseFace, faceChoices, faceDistance, faceShape, faceSpec, type FaceSpec } from '../src/botFace';

const drawn = (spec: FaceSpec) => {
  const { body, parts, eyes } = faceShape(spec);
  return createHash('sha256').update(JSON.stringify([body, parts, Object.values(eyes).map((n) => n.toFixed(3))])).digest('hex').slice(0, 16);
};

/** Bots store the seed alone: a change here gives every Bot there is another face. */
const GOLDEN: Array<[seed: string, look: string, drawing: string]> = [
  ['Travel#0', 'dome sprout 0', 'f80f01c1b5957aa6'],
  ['Builder#3', 'shield tuft 4', 'd21366330e6487c0'],
  ['Frontend#26', 'peak cat 1', '22df81d7b9a09b30'],
  ['Tester#43', 'flower sprout 2', 'a21353cf9bd71746'],
  ['旅行', 'drop none 1', '128afa4d0414c57d'],
  ['ears#2', 'penta antenna 2', 'dcd609041c1e6549'],
];

test('a seed always draws the same face', () => {
  for (const [seed, look, drawing] of GOLDEN) {
    const spec = faceSpec(seed);
    assert.equal(`${spec.body} ${spec.top} ${spec.hue}`, look, seed);
    assert.equal(drawn(spec), drawing, seed);
  }
  // The last draw: it moves when a draw before it is added or dropped.
  assert.equal(faceSpec('Travel').phase, 0.4798828912898898);
});

test('the agreed four Bots get the faces they were agreed with', () => {
  const used: FaceSpec[] = [];
  for (const name of ['Travel', 'Builder', 'Frontend', 'Tester']) used.push(chooseFace(name, used));
  assert.deepEqual(used.map((face) => face.seed), ['Travel#0', 'Builder#3', 'Frontend#26', 'Tester#43']);
});

test('no face is a bare circle, and every one stays near its box', () => {
  for (let i = 0; i < 500; i++) {
    const spec = faceSpec(`face ${i}`);
    assert.ok(spec.body !== 'round' || spec.top !== 'none');
    const numbers = faceShape(spec).body.match(/-?\d+(\.\d+)?/g)!.map(Number);
    assert.ok(Math.min(...numbers) >= 0 && Math.max(...numbers) <= 100, spec.seed);
  }
});

test('distance: none to itself, the same both ways, and a hue counts', () => {
  const travel = faceSpec('Travel#0');
  const builder = faceSpec('Builder#3');
  assert.equal(faceDistance(travel, travel), 0);
  assert.equal(faceDistance(travel, builder), faceDistance(builder, travel));
  assert.ok(faceDistance(travel, { ...travel, hue: 3 }) > 0);
});

test('a name’s face keeps clear of the faces in use', () => {
  const alone = chooseFace('Travel', []);
  const beside = chooseFace('Travel', [alone]);
  assert.notEqual(beside.seed, alone.seed);
  assert.ok(faceDistance(beside, alone) > 0.5);
});

test('choices: the name’s own face first, six different ones, six others on the next page', () => {
  const used = [faceSpec('Builder#3')];
  const first = faceChoices('Travel', used, 6, 0);
  const next = faceChoices('Travel', used, 6, 1);
  assert.equal(first[0].seed, chooseFace('Travel', used).seed);
  assert.equal(new Set([...first, ...next].map((face) => face.seed)).size, 12);
  assert.deepEqual(faceChoices('Travel', used, 6, 1), next);
  for (const face of first) for (const other of first) if (face !== other) assert.ok(faceDistance(face, other) > 0.15);
});
