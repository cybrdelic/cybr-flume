'use strict';
const assert = require('node:assert/strict');
const { FlipTank } = require('../dist/solver-worker.js');

const tank = (preset = 'drop', quality = 'high') => new FlipTank(preset, quality, false, false);
const disableMirror = t => { t.fillSidewallVerticalVelocity = () => {}; };

function checkMirrorStencil() {
  const t = tank();
  const { nx, ny, nz, sx, sz, grid, before } = t;
  const arrays = [...grid, ...before];
  arrays.forEach((a, k) => a.forEach((_, i) => { a[i] = (i + .125) * (k + 1); }));
  const original = arrays.map(a => a.slice());
  const pressure = t.pressure.slice();
  const wall = t.wall.slice();

  t.fillSidewallVerticalVelocity();

  let changed = 0;
  for (let k = 0; k <= nz + 1; k++) for (let j = 0; j <= ny + 1; j++) for (let i = 0; i <= nx + 1; i++) {
    const id = i + j * sx + k * sz;
    const sideGhost = j >= 1 && (i === 0 || i === nx + 1 || k === 0 || k === nz + 1);
    const source = sideGhost ? Math.min(nx, Math.max(1, i)) + j * sx + Math.min(nz, Math.max(1, k)) * sz : id;
    for (let mode = 0; mode < arrays.length; mode++) {
      const expected = original[mode][mode === 1 || mode === 4 ? source : id];
      assert.equal(arrays[mode][id], expected);
    }
    if (sideGhost) changed++;
  }
  assert.equal(changed, 3796);
  assert.deepEqual(t.pressure, pressure);
  assert.deepEqual(t.wall, wall);
}

function restSeed(t) {
  const [nx, ny, nz] = [81, 11, 43];
  const [w, h, d] = [5.2, 2.8, 2.8];
  const nominalMarkerVolume = (w / 81) * (h / 44) * (d / 44);
  t.count = nx * ny * nz;
  const depth = t.count * nominalMarkerVolume / (w * d);
  for (let k = 0, b = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, b += 4) {
    t.position[b] = (i + .5) * w / nx - w / 2;
    t.position[b + 1] = (j + .5) * depth / ny;
    t.position[b + 2] = (k + .5) * d / nz - d / 2;
    t.position[b + 3] = 0;
  }
  for (const a of [...t.velocity, ...t.transport]) a.fill(0);
  t.classify();
  return t.position.slice(0, 4 * t.count);
}

function assertNoRigidFlux(t) {
  const { nx, ny, nz, sx, sz, grid: [u, v, w] } = t;
  for (let j = 1; j <= ny; j++) for (let k = 1; k <= nz; k++) {
    const a = 1 + j * sx + k * sz;
    assert.equal(Math.abs(u[a]) + Math.abs(u[a + nx]), 0);
  }
  for (let i = 1; i <= nx; i++) for (let k = 1; k <= nz; k++) {
    const a = i + sx + k * sz;
    assert.equal(Math.abs(v[a]) + Math.abs(v[a + ny * sx]), 0);
  }
  for (let i = 1; i <= nx; i++) for (let j = 1; j <= ny; j++) {
    const a = i + j * sx + sz;
    assert.equal(Math.abs(w[a]) + Math.abs(w[a + nz * sz]), 0);
  }
}

function displacementP95(t, seed) {
  const q = new Float64Array(t.count);
  assert.equal(t.count * 4, seed.length);
  for (let i = 0, b = 0; i < t.count; i++, b += 4) {
    const x = t.position[b], y = t.position[b + 1], z = t.position[b + 2];
    assert.ok(Number.isFinite(x + y + z) && Math.abs(x) <= 2.6 && y >= 0 && y <= 2.8 && Math.abs(z) <= 1.4);
    q[i] = Math.hypot(x - seed[b], y - seed[b + 1], z - seed[b + 2]);
  }
  return q.sort()[Math.floor(.95 * (t.count - 1))];
}

function checkDeepRest() {
  const control = tank(), corrected = tank();
  disableMirror(control);
  const seed = restSeed(control);
  assert.deepEqual(seed, restSeed(corrected));
  assert.ok(control.kernels && corrected.kernels, 'WASM-backed fixture');
  for (let f = 1; f <= 36; f++) {
    control.step(1 / 36);
    corrected.step(1 / 36);
    assertNoRigidFlux(control);
    assertNoRigidFlux(corrected);
  }
  assert.equal(control.time, corrected.time);
  const stock = displacementP95(control, seed), mirrored = displacementP95(corrected, seed);
  assert.ok(stock > .18, 'baseline must reproduce the deeper rest error');
  assert.ok(mirrored < .014 && mirrored < .07 * stock, 'mirror must substantially reduce, not hide, marker motion');
  console.log('684 mm initially still fixture p95 drift (mm)', { baseline: stock * 1e3, mirrored: mirrored * 1e3 });
}

function checkUnaffectedOwnership() {
  for (const [quality, probe] of [['low', false], ['medium', false], ['high', true]]) {
    const a = tank('drop', quality), b = tank('drop', quality);
    b.fillSidewallVerticalVelocity = () => assert.fail('mirror called outside qualified High/static-wall scope');
    if (probe) for (const t of [a, b]) t.setProbe(true, -.4, .46, .12);
    for (let k = 0; k < 8; k++) {
      a.step(1 / 36);
      b.step(1 / 36);
      assert.deepEqual(a.position, b.position);
      assert.deepEqual(a.velocity, b.velocity);
      assert.deepEqual(a.transport, b.transport);
      if (probe) assert.ok(a.getProbe().active);
    }
  }
}

checkMirrorStencil();
checkDeepRest();
checkUnaffectedOwnership();
