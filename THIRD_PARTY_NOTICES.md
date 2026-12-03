# Assets and attribution

## Environment lighting

The baked environment atlas uses Greg Zaal's `forest.exr` and `studio.exr` HDR images as distributed in Blender's studio-light assets. [Blender's bundled world-HDRI notice](https://github.com/blender/blender/blob/main/release/datafiles/studiolights/world/license.txt) and [Poly Haven's asset license](https://polyhaven.com/license) identify those HDR images as [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Flume resamples the two panoramas and applies its own lighting treatment; it does not bundle the original EXR files or any Blender application code. See [environment credits](dist/environment-credits.txt).

## Diagnostic media

The PNG and MP4 in `docs/media/` are original CYBR Flume diagnostics generated from the project’s simulated particle states. They are not photographs, stock footage, or water-render captures, and the video contains no audio. Other media are not included.
