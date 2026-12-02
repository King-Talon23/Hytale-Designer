// The keys' movement (site/app/hymove.js) against what was measured in the game: the jump, the speeds, the landing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMover, FOOT, MOUNT } from '../../site/app/hymove.js';

const run = (m, steps, input) => {
  for (let i = 0; i < steps; i++) m.one(input);
};

test('a held jump follows the recorded arc', () => {
  const m = createMover(FOOT),
    seen = [];
  for (let i = 0; i < 25; i++) {
    m.one({ jump: true });
    seen.push(m.y);
  }
  // heights recorded in game after 1, 3 and 5 steps of a jump, and its top
  assert.ok(Math.abs(seen[0] - 0.188) < 0.002);
  assert.ok(Math.abs(seen[2] - 0.537) < 0.002);
  assert.ok(Math.abs(seen[4] - 0.85) < 0.002);
  assert.ok(Math.abs(Math.max(...seen) - 2.076) < 0.004);
});

test('a tapped jump is lower than a held one', () => {
  const top = hold => {
    const m = createMover(FOOT);
    let hi = 0;
    for (let i = 0; i < 60; i++) {
      m.one({ jump: hold || i === 0 });
      hi = Math.max(hi, m.y);
    }
    return hi;
  };
  assert.ok(top(false) < top(true) * 0.6);
});

test('speeds settle at the game values', () => {
  const sp = (cfg, input) => {
    const m = createMover(cfg);
    run(m, 240, input);
    return Math.hypot(m.vx, m.vz);
  };
  assert.ok(Math.abs(sp(FOOT, { z: 1 }) - 5.5) < 0.01);
  assert.ok(Math.abs(sp(FOOT, { z: 1, sprint: true }) - 5.5 * 1.273) < 0.01);
  assert.ok(Math.abs(sp(FOOT, { z: -1, sprint: true }) - 5.5 * 0.65) < 0.01);
  assert.ok(Math.abs(sp(FOOT, { x: 1 }) - 5.5 * 0.8) < 0.01);
  assert.ok(Math.abs(sp(FOOT, { z: 1, crouch: true }) - 5.5 * 0.55) < 0.01);
  assert.ok(Math.abs(sp(MOUNT, { z: 1 }) - 8) < 0.01);
  assert.ok(Math.abs(sp(MOUNT, { z: 1, sprint: true }) - 8 * 1.65) < 0.01);
});

test('landing takes a tenth of the speed and letting go stops', () => {
  const m = createMover(FOOT);
  run(m, 240, { z: 1 });
  m.one({ z: 1, jump: true });
  let before = 0;
  while (!m.ground) {
    before = Math.hypot(m.vx, m.vz);
    m.one({ z: 1, jump: true });
  }
  assert.ok(Math.abs(Math.hypot(m.vx, m.vz) / before - 0.9) < 0.01);
  run(m, 120, {});
  assert.equal(Math.hypot(m.vx, m.vz), 0);
});

test('the same at any frame rate', () => {
  const a = createMover(FOOT),
    b = createMover(FOOT);
  for (let i = 0; i < 30; i++) a.step(1 / 30, { z: 1 });
  for (let i = 0; i < 144; i++) b.step(1 / 144, { z: 1 });
  assert.ok(Math.abs(a.vz - b.vz) < 0.2);
});
