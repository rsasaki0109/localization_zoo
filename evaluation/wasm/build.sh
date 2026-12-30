#!/usr/bin/env bash
# Builds docs/simulator/methods.js: the C++ odometry pipelines of papers/ as
# WebAssembly, embedded in one script. Needs emcc (Debian/Ubuntu: emscripten)
# and the Eigen 3 headers.
#   usage: evaluation/wasm/build.sh [output.js]
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="${1:-$root/docs/simulator/methods.js}"
eigen="${EIGEN3_INCLUDE_DIR:-/usr/include/eigen3}"
# Eigen alone, not the rest of /usr/include.
inc="$(mktemp -d)"
trap 'rm -rf "$inc"' EXIT
ln -s "$eigen/Eigen" "$inc/Eigen"

methods=(kiss_icp genz_icp adaptive_icp student_t_lo tricp_lo gnc_lo)
flags=(-I"$inc" -I"$root/common/include" -I"$root/papers/litamin2/include"
  -I"$root/papers/imls_slam/include")
src=("$root/evaluation/wasm/odometry_wasm.cpp"
  "$root/papers/litamin2/src/litamin2_odometry.cpp"
  "$root/papers/imls_slam/src/imls_paper_odometry.cpp")
for m in "${methods[@]}"; do
  flags+=(-I"$root/papers/$m/include")
  src+=("$root/papers/$m/src/$m.cpp")
done

emcc -std=c++17 -O3 -DNDEBUG -DEIGEN_NO_DEBUG "${flags[@]}" "${src[@]}" -o "$out" \
  -sMODULARIZE=1 -sEXPORT_NAME=LZMethods -sSINGLE_FILE=1 -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=33554432 -sFILESYSTEM=0 \
  -sEXPORTED_FUNCTIONS=_lz_input,_lz_create,_lz_process,_lz_free \
  -sEXPORTED_RUNTIME_METHODS=HEAPF64
