# CYBR FLUME

An interactive liquid tank: drop, stir, or drive a solid through a 3D FLIP/PIC simulation and watch the water, spray, and caustics respond in WebGL 2.

<p align="center">
  <a href="docs/media/flume-wall-diagnostic.mp4"><img src="docs/media/readme-hero.gif" alt="Original, wall-corrected, and known-boundary particle runs" width="100%" /></a><br />
  <sub><b>Same tank · Three boundary treatments</b> &middot; 4.1-second particle comparison at quarter speed &middot; <a href="docs/media/flume-wall-diagnostic.mp4">Watch full clip (MP4)</a></sub>
</p>

## Gallery
<table>
  <tr>
    <td align="center" width="33%">
      <a href="docs/media/readme-detail-a.jpg"><img src="docs/media/readme-detail-a.jpg" alt="Early in the rest test" width="300" /></a><br />
      <b>Before the wall fix</b><br />
      <sub>All three boundary treatments at the same moment.</sub>
    </td>
    <td align="center" width="33%">
      <a href="docs/media/readme-detail-b.jpg"><img src="docs/media/readme-detail-b.jpg" alt="Later in the rest test" width="300" /></a><br />
      <b>After the wall fix</b><br />
      <sub>See which particles drift as the test progresses.</sub>
    </td>
    <td align="center" width="33%">
      <a href="docs/wall-boundary.md"><img src="docs/media/flume-wall-benchmark.png" alt="Particle-level check" width="300" /></a><br />
      <b>Particle-level check</b><br />
      <sub>Three boundary treatments under the same waterline.</sub>
    </td>
  </tr>
</table>

## Highlights

- **Drive the tank.** Switch between a surge, a drop impact, and crossing waves. Orbit to the waterline or move the displacer through the water.
- **Keep the solver off the UI thread.** A WebAssembly-backed worker advances the particle-and-grid state. A separate effects worker handles spray and whitewater.
- **Check the boundary.** At High quality, the sidewall fix reduced 1-second p95 drift in the 684 mm rest test from **210.8 mm to 10.4 mm**. It does not smooth or fix the rebound crest.

## Quick start

```sh
python3 -m http.server 8000 --directory dist
```

Open [localhost:8000](http://localhost:8000/) in a WebGL 2 browser. No package install or CDN is needed. Start with **Plunge** and **Waterline**, or switch **Orbit** to **Displacer** to move the sphere.

## Project layout

- [`dist/solver-worker.js`](dist/solver-worker.js) — FLIP/PIC stepping, pressure, and tank boundaries.
- [`dist/fluid.js`](dist/fluid.js) and [`dist/fast-front.js`](dist/fast-front.js) — reconstruct the surface for WebGL.
- [`dist/effects-worker.js`](dist/effects-worker.js) — spray and secondary effects.
- [`src/`](src/) — solver, worker, and WASM regression checks.

## Checks and scope

Use Node.js 24 for these checks. No package install is needed.

```sh
node src/release-check.mjs
node src/solver-wall-check.cjs
node src/solver-check.cjs
node src/solver-probe-check.cjs
node src/solver-spray-check.mjs
python3 src/build_flume_kernels.py --check
```

These checks cover the wall boundary, solver invariants, displacer interaction and secondary spray. They are not an end-to-end browser performance benchmark. Flume V3 is a bounded tank, not an ocean-scale solver. The optics and whitewater are realtime approximations. See [environment credits](dist/environment-credits.txt) and [asset notices](THIRD_PARTY_NOTICES.md) for the bundled panoramas and diagnostic media. The project code does not include an open-source license.
