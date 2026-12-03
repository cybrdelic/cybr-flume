import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = resolve(root, 'dist');
const types = new Map([
  ['.css', 'text/css'], ['.html', 'text/html'],
  ['.js', 'text/javascript'], ['.txt', 'text/plain'],
]);
const files = await readdir(dist, { withFileTypes: true });
const available = new Set(files.filter(x => x.isFile()).map(x => '/' + x.name));
const server = createServer(async (req, res) => {
  const target = req.url === '/' ? '/index.html' : req.url;
  if (!available.has(target)) { res.writeHead(404).end(); return; }
  try {
    const data = await readFile(resolve(dist, target.slice(1)));
    res.writeHead(200, { 'Content-Type': types.get(extname(target)) + '; charset=utf-8' }).end(data);
  } catch (error) { res.writeHead(500).end(String(error)); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const pending = ['/'], visited = new Set();
try {
  for (const path of pending) {
    if (visited.has(path)) continue;
    visited.add(path);
    const url = new URL(path, base);
    assert.equal(url.origin, base);
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    assert.equal(response.status, 200, path);
    const text = await response.text();
    const suffix = extname(path) || '.html';
    assert.ok(response.headers.get('content-type').startsWith(types.get(suffix)));
    const specifiers = patterns(suffix).flatMap(pattern => [...text.matchAll(pattern)].map(m => m[1]));
    for (const specifier of specifiers) {
      if (specifier.startsWith('#')) continue;
      const remote = new URL(specifier, url);
      assert.equal(remote.origin, base, 'app makes an off-origin request: ' + specifier);
      assert.ok(available.has(remote.pathname), 'missing bundled dependency: ' + specifier);
      pending.push(remote.pathname);
    }
  }
  assert.equal((await fetch(base + '/not-bundled')).status, 404);
  for (const file of available) {
    if (file.endsWith('.js') || file.endsWith('.css')) assert.ok(visited.has(file), 'unreachable module ' + file);
  }
  assert.ok(visited.has('/main.js') && visited.has('/solver-worker.js') && visited.has('/effects-worker.js'));
} finally {
  server.close();
}

function patterns(suffix) {
  if (suffix === '.html') return [/(?:src|href)=["']([^"']+)["']/g];
  if (suffix !== '.js') return [];
  return [
    /\bimport[^;\n]*?\bfrom\s+['"]([^'"]+)['"]/g,
    /new\s+URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g,
  ];
}

for (const name of ['README.md', 'THIRD_PARTY_NOTICES.md', 'docs/wall-boundary.md']) {
  const body = await readFile(resolve(root, name), 'utf8');
  for (const [, local] of body.matchAll(/\]\(([^\s)]+)\)/g)) {
    if (/^(https?:\/\/|#)/.test(local)) continue;
    assert.ok((await stat(fileURLToPath(new URL(local, new URL('../' + name, import.meta.url))))).isFile(), local);
  }
}
for (const [name, start, marker] of [
  ['flume-wall-benchmark.png', 1, 'PNG'],
  ['flume-wall-diagnostic.mp4', 4, 'ftyp'],
]) {
  const bytes = await readFile(resolve(root, 'docs/media', name));
  assert.ok(bytes.length < 3_000_000);
  assert.equal(bytes.toString('ascii', start, start + marker.length), marker);
}

// Run the actual browser worker files under real worker threads with a
// narrow adapter for the Web Worker global and transferable messages.
const workerScript = `
  const { parentPort, workerData } = require('node:worker_threads');
  globalThis.WorkerGlobalScope = class {};
  globalThis.self = new WorkerGlobalScope();
  self.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
  import(workerData).then(() => {
    parentPort.on('message', data => self.onmessage({data}));
    parentPort.postMessage({type: 'worker-ready'});
  }).catch(error => { throw error; });
`;
const launch = path => new Worker(workerScript, {
  eval: true, workerData: new URL('../dist/' + path, import.meta.url).href,
});
const recv = async worker => (await once(worker, 'message', { signal: AbortSignal.timeout(15_000) }))[0];
function send(worker, data, transfer = []) {
  const next = recv(worker);
  worker.postMessage(data, transfer);
  return next;
}
const solver = launch('solver-worker.js'), effects = launch('effects-worker.js');
try {
  for (const first of await Promise.all([recv(solver), recv(effects)])) assert.equal(first.type, 'worker-ready');
  const init = await send(solver, { type: 'init', preset: 'drop', quality: 'high' });
  assert.equal(init.type, 'frame');
  assert.equal(init.quality, 'high');
  assert.equal(init.count, 38844);
  assert.equal(init.buffer.byteLength, init.count * 16);
  assert.equal(init.time, 0);
  const dt = 1 / 36;
  const frames = [init, await send(solver, { type: 'step', dt })];
  assert.equal(frames[1].time, dt);
  assert.ok(frames[1].activeCells > 0 && frames[1].pressureSweeps > 0);
  for (const f of frames) {
    assert.equal(f.count, init.count);
    const b = f.buffer;
    const fx = await send(effects, {
      type: 'frame', epoch: 0, time: f.time, count: f.count, radius: f.radius,
      lightMode: 0, buffer: b,
    }, [b]);
    assert.equal(b.byteLength, 0, 'driver must transfer rather than alias packet');
    assert.equal(fx.type, 'snapshot', fx.message);
    assert.equal(fx.state.time, f.time);
    assert.ok(fx.state.lightTime <= f.time);
    for (const key of ['caustic', 'volume', 'air', 'foamVertices', 'sprayVertices']) {
      assert.ok(ArrayBuffer.isView(fx.state[key]), 'missing effects data: ' + key);
    }
    assert.ok(fx.state.volume.length > 0 && fx.state.caustic.length > 0);
  }
  const reset = await send(solver, { type: 'reset', preset: 'surge', quality: 'low' });
  assert.equal(reset.quality, 'low');
  assert.equal(reset.preset, 'surge');
  assert.notEqual(reset.count, init.count);
} finally {
  await Promise.all([solver.terminate(), effects.terminate()]);
}

console.log('OK: all ' + visited.size + ' live app files over HTTP; readme/media links; real High solver/effects transfers and Low reset. No WebGL context in this check.');
