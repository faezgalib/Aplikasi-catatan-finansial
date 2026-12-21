import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slicePath } from '../js/donut.js';

const TAU = Math.PI * 2;

test('irisan donut: selalu bentuk yang sah, dari sangat tipis sampai hampir penuh', () => {
  for (let w = 0.0005; w < TAU; w += 0.013) {
    for (const a of [0, 1.7, 4]) {
      const { d, c } = slicePath(a, a + w);
      assert.ok(d.startsWith('M') && d.endsWith('Z') && !/NaN|Infinity|undefined/.test(d), `lebar ${w}: ${d}`);
      assert.ok(c >= 0);
    }
  }
});

test('irisan donut: kosong saat tertutup, cincin utuh saat 100%', () => {
  assert.equal(slicePath(2, 2).d, '');
  assert.equal(slicePath(0, TAU).d.match(/Z/g).length, 2);
});
