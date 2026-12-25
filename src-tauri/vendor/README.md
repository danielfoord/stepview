# Bundled crates

Modified copies of two crates of [truck](https://github.com/ricosjp/truck), by Yoshinori Tanimura
and contributors, under the Apache License 2.0 (`LICENSE` in each folder).

| Crate | Version | Changed |
| --- | --- | --- |
| `truck-stepio` | 0.3.0 | `src/in/mod.rs`: unclamped B-spline curves are clamped to their valid domain. The curve in space of a `surface_curve` is used first. Hyperbolas and parabolas get their exact ends, and a parabola is no longer read as a hyperbola. `express/`, an ISO schema that the build does not use, is left out. |
| `truck-geotrait` | 0.4.0 | `src/algo/curve.rs`: a limit on how often a curve is subdivided, and a stop at NaN distances. |

The changes are marked with `stepview patch`.
