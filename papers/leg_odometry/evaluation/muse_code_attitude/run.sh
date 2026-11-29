#!/usr/bin/env bash
# Builds muse_code_attitude against the public MUSE headers and runs it on the
# first 20000 rows of CYN-1.  Usage: run.sh <DATA dir of grandtour_benchmark.py> <work dir>
set -euo pipefail
DATA=$1; W=$2; HERE=$(cd "$(dirname "$0")" && pwd)
B=https://raw.githubusercontent.com/iit-DLSLab/muse/main/muse_ws/src/state_estimator/include/state_estimator
mkdir -p "$W"/inc/state_estimator/{Observers,Models} "$W"/stub/ros "$W"/stub/gtest
for f in lib.hpp EigenExtra.hpp Estimator.hpp; do curl -sfL -o "$W/inc/state_estimator/$f" "$B/$f"; done
for f in Observer.hpp NLO.hpp EKF.hpp XKF.hpp; do curl -sfL -o "$W/inc/state_estimator/Observers/$f" "$B/Observers/$f"; done
for f in attitude_bias_NLO.hpp attitude_bias_XKF.hpp; do curl -sfL -o "$W/inc/state_estimator/Models/$f" "$B/Models/$f"; done
printf '#pragma once\n#include <cstdint>\nnamespace ros { struct Time { uint32_t sec, nsec; }; struct WallTime { uint32_t sec, nsec; }; }\n' > "$W/stub/ros/ros.h"
printf '#pragma once\n#define FRIEND_TEST(a,b)\n' > "$W/stub/gtest/gtest_prod.h"
g++ -O2 -std=c++17 -I"$W/inc" -I"$W/stub" -I/usr/include/eigen3 "$HERE/muse_code_attitude.cpp" -o "$W/muse_code_attitude"
head -20001 "$DATA/CYN-1/sensor_data.csv" > "$W/cyn1_prefix.csv"
"$W/muse_code_attitude" "$W/cyn1_prefix.csv" "$W/code_attitude.tum"
