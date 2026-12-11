import assert from 'node:assert/strict';
import test from 'node:test';
import { getReplayVisibility } from '../cloudflarePages/home-war-replay.js';

const rect = (left, top, right, bottom) => ({ left, top, right, bottom });
const phone = rect(0, 0, 390, 740);
const header = rect(0, 0, 390, 114);

test('replay is fully visible only between the sticky header and viewport edges', () => {
  assert.deepEqual(getReplayVisibility(rect(20, 114, 370, 450), phone, header), { visible: true, fullyVisible: true });
  assert.deepEqual(getReplayVisibility(rect(20, 100, 370, 435), phone, header), { visible: true, fullyVisible: false });
  assert.deepEqual(getReplayVisibility(rect(20, 425, 370, 760), phone, header), { visible: true, fullyVisible: false });
  assert.deepEqual(getReplayVisibility(rect(20, -210, 370, 114), phone, header), { visible: false, fullyVisible: false });
});

test('full replay visibility follows a zoomed viewport and allows subpixel rounding only', () => {
  const zoomed = rect(55, 170, 338, 580);
  assert.equal(getReplayVisibility(rect(55, 200, 338, 500), zoomed, header).fullyVisible, true);
  assert.equal(getReplayVisibility(rect(54, 200, 338, 500), zoomed, header).fullyVisible, false);
  assert.equal(getReplayVisibility(rect(55, 200, 338, 580.3), zoomed, header).fullyVisible, true);
  assert.equal(getReplayVisibility(rect(55, 200, 338, 581), zoomed, header).fullyVisible, false);
});
