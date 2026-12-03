# CYBR WATER · Flume

Flume is an interactive 3D liquid tank. Its particle-and-grid solver runs off the UI thread while WebGL 2 reconstructs the liquid surface, traces the view through the tank, and renders caustics, foam and spray.

[Browser entry point](dist/index.html) · [Solver](dist/solver-worker.js) · [Validation](#checks-and-scope)

## Run locally

From a checkout of this repository, serve `dist/` over HTTP. No package install or build step is required. The app runs locally without any external CDN or remote API.

```sh
python3 -m http.server 8000 --directory dist
```

Open **http://localhost:8000/** in a browser with WebGL 2 and hardware acceleration. Don't open the page directly as a file: it loads modules and workers. Select Low quality or the 30 fps target on slower devices. Frame target is a pacing setting, not a measured FPS guarantee.

## Drive the tank

| Control | What it does |
| --- | --- |
| **Wave tank / Plunge / Cross swell** | Switch between a surge, a drop impact, and intersecting waves. |
| **Orbit / Displacer** | Orbit by dragging, and zoom by scrolling or pinching. Switch to Displacer to move the orange sphere; **Height** controls its vertical position and **Lift out** clears it from the water. |
| **Tank / Waterline / Overhead** | Choose a camera viewpoint. |
| **Wave / Drop / Stir** | Apply a new disturbance without reloading. |
| **Pause / ¼× / Reset** | Pause, play at quarter speed, or reset the current scene. |
| **Quality / Frame target / Lighting** | Change the work budget, select 30 or 60 fps pacing, and compare daylight with dusk. |

## How it works

- **Liquid:** [`solver-worker.js`](dist/solver-worker.js) advances a 3D FLIP/PIC tank on a staggered velocity grid. It transfers momentum between particles and grid, projects pressure, and handles the moving sphere as a solid boundary. The checked-in worker embeds WebAssembly transfer kernels; [`build_flume_kernels.py`](src/build_flume_kernels.py) is their source generator.
- **Surface:** [`fluid.js`](dist/fluid.js) and [`fast-front.js`](dist/fast-front.js) reconstruct and shade liquid from the simulated state. [`caustics.js`](dist/caustics.js) handles the tank lighting effect.
- **Secondary motion:** [`effects-worker.js`](dist/effects-worker.js), [`spray-dynamics.js`](dist/spray-dynamics.js), and [`whitewater.js`](dist/whitewater.js) handle spray and foam without blocking the UI loop.
- **Frame pacing:** [`pacing.js`](dist/pacing.js) and [`main.js`](dist/main.js) coordinate worker updates and presentation. Live counters report particles, step time, and achieved frame rate; GPU timing is shown when available.

## Tested solver fix: sidewall velocity

High quality now mirrors the vertical velocity just outside the tank's sidewalls before transferring grid velocity back to the liquid particles. Mirroring both the old and projected value stops the FLIP increment from picking up gravity that pressure never corrected. The mirror does not run while the curved displacer is present.

![Three fixed-view particle panels compare stock, mirrored walls and an experimental known-boundary control](docs/media/flume-wall-benchmark.png)

[Download the 4.11 s particle comparison (MP4)](docs/media/flume-wall-diagnostic.mp4) · [Method, measurements and limits](docs/wall-boundary.md)

In the 684 mm seeded rest test, p95 particle drift after one second fell from **210.8 mm to 10.4 mm**. The third lane is a separate stationary experiment with known boundary inputs, not part of the patch. These are particle diagnostics at quarter speed, not a water render or proof that the rebound surface is fixed.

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
