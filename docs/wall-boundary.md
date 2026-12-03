# Flume sidewall correction

The pressure solver does not touch the exterior half-cell holding staggered vertical velocity just outside an axis-aligned sidewall. The FLIP/PIC gather still reads that slot. Stock applies gravity there before pressure and mixes that unprojected velocity into the nearby particle transfer. The sidewall's free-slip extension must match its interior tangential velocity instead.

The patch copies the adjacent interior vertical slot into the matching halo slot after projection and before particle gather. It mirrors both the old scatter value and the new projected value, so their FLIP difference uses one boundary condition. It affects only High quality and only when there is no active or withdrawing curved displacer. It changes neither the pressure equation, body forces, surface extraction nor the renderer. Other quality settings and curved displacer behavior retain the stock path.

## Controlled results

| Same zero-velocity seed | Baseline | Mirrored wall |
| --- | ---: | ---: |
| 684.09 mm deep, 1 s: p95 marker drift | 210.8 mm | 10.4 mm |
| 636.36 mm deep, 2.25 s: spurious kinetic energy per unit density | 0.16081 m⁵/s² | 0.000181 m⁵/s² |

The 684 mm media use all 37 consecutive 36 Hz solver states for each arm, recorded as orthographic particle diagnostics at ¼ speed. They are not water-render screenshots. The third arm uses independently known boundary geometry, local material volumes, and an equilibrium pressure seed. That arm is a separate static experiment, not a feature in this branch. Its small residual drift does not establish a moving-interface fix.

The shipped change removes the wall-transfer cause demonstrated here; fine rebound-surface roughness, true moving contact ownership and optical shimmer are separate. The high-quality curved-body path was kept unchanged deliberately; it is not a verified general-purpose surface fix.

Run the checked-in worker's deterministic stencil, seeded-rest and unaffected-scope checks:

```sh
node src/solver-wall-check.cjs
```
