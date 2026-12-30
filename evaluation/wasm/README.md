# Odometry methods in the browser

`odometry_wasm.cpp` wraps eight pipelines of `papers/` for the
[3D simulator](../../docs/simulator/lidar3d.html). `build.sh` compiles them,
unchanged, to `docs/simulator/methods.js` (WebAssembly embedded in one script,
committed). Rebuild after changing one of the pipelines or the wrapper:

```bash
sudo apt-get install emscripten libeigen3-dev   # built with emcc 3.1.6
evaluation/wasm/build.sh
```

| id | method | setting (as in `pcd_dogfooding`) |
|---|---|---|
| 0 | KISS-ICP | `--kiss-upstream-profile --kiss-model-deviation-threshold --kiss-geman-mcclure-kernel --kiss-map-min-point-distance 0.2236068` |
| 1 | GenZ-ICP | defaults |
| 2 | Adaptive-ICP | defaults |
| 3 | Student-T-LO | defaults |
| 4 | TrICP-LO | defaults |
| 5 | GNC-LO | defaults |
| 6 | LiTAMIN2 | `--litamin2-paper-odometry` |
| 7 | IMLS-SLAM | `--imls-slam-paper-odometry` |

## Check against the benchmark program

Position RMSE in metres over the first 40 sweeps of the simulator's city (seed
7, rolling sweep off), written out as PCD and run through `pcd_dogfooding
--no-gt-seed --association-mode legacy-auto` with the settings above. "Wrapper"
is `odometry_wasm.cpp` compiled for x86-64.

| method | `pcd_dogfooding` | wrapper, x86-64 | wrapper, WebAssembly |
|---|---:|---:|---:|
| KISS-ICP | 0.3061 | 0.3061 | 0.2872 |
| GenZ-ICP | 8.5652 | 8.5652 | 2.1713 |
| Adaptive-ICP | 0.0319 | 0.0326 | 0.0304 |
| Student-T-LO | 0.0227 | 0.0227 | 0.0191 |
| TrICP-LO | 0.0196 | 0.0196 | 0.0195 |
| GNC-LO | 0.0330 | 0.0330 | 0.0252 |
| LiTAMIN2 | 0.0625 | 0.0625 | 0.0625 |
| IMLS-SLAM | 8.3859 | 8.3859 | 8.3864 |

The likely reason for the differences in the last column is `std::size_t`: it
has 32 bits in WebAssembly, so the hash maps store the voxels in another order.
GenZ-ICP falls behind the car in all three, by different amounts.

These are sweeps of a simulator. They check the wrapper and say nothing about
the accuracy of the methods on real data.
