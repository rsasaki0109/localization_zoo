// Synthetic quadruped for the mechanism tests: a smooth base trajectory
// with turning, rolling and pitching, feet that stay fixed in the world while
// in stance and move during swing, and the IMU and kinematic measurements
// that follow from it.
#pragma once

#include <Eigen/Dense>
#include <cmath>
#include <random>
#include <vector>

#include "leg_odometry/lie.h"
#include "leg_odometry/types.h"

namespace leg_odometry::sim {

struct Sample {
  double t;
  Eigen::Matrix3d R;
  Eigen::Vector3d p, v;
  Eigen::Vector3d gyro, acc;            // noise free, IMU frame
  std::vector<FootMeasurement> feet;    // noise free, IMU frame
};

struct Gait {
  int legs = 4;
  double period = 0.6;  // s, one full cycle
  // Stance phases: leg l is in stance when fmod(t / period + offset[l], 1) < duty.
  std::vector<double> offset{0.0, 0.5, 0.5, 0.0};  // trot: LF+RH, RF+LH
  double duty = 0.6;
  std::vector<Eigen::Vector3d> nominal{{0.35, 0.2, -0.5}, {0.35, -0.2, -0.5}, {-0.35, 0.2, -0.5}, {-0.35, -0.2, -0.5}};
};

inline Eigen::Matrix3d trueRotation(double t) {
  const double yaw = 0.25 * t + 0.3 * std::sin(0.7 * t);
  const double pitch = 0.05 * std::sin(1.3 * t);
  const double roll = 0.04 * std::sin(2.1 * t + 0.5);
  return (Eigen::AngleAxisd(yaw, Eigen::Vector3d::UnitZ()) * Eigen::AngleAxisd(pitch, Eigen::Vector3d::UnitY()) *
          Eigen::AngleAxisd(roll, Eigen::Vector3d::UnitX()))
      .toRotationMatrix();
}

inline Eigen::Vector3d truePosition(double t) {
  // Forward along a curve, with a small bounce.
  return {1.5 * std::sin(0.3 * t) + 0.5 * t, 1.2 * (1.0 - std::cos(0.3 * t)), 0.02 * std::sin(6.0 * t)};
}

inline std::vector<Sample> simulate(const Gait& gait, double duration, double dt, double gravity = 9.81) {
  const double h = 1e-4;
  const Eigen::Vector3d g(0.0, 0.0, -gravity);
  std::vector<Sample> out;
  std::vector<Eigen::Vector3d> foothold(gait.legs);
  std::vector<bool> was_stance(gait.legs, false);
  const int n = static_cast<int>(duration / dt) + 1;
  for (int k = 0; k < n; ++k) {
    const double t = k * dt;
    Sample s;
    s.t = t;
    s.R = trueRotation(t);
    s.p = truePosition(t);
    s.v = (truePosition(t + h) - truePosition(t - h)) / (2 * h);
    const Eigen::Vector3d a = (truePosition(t + h) - 2 * s.p + truePosition(t - h)) / (h * h);
    s.gyro = logSO3(trueRotation(t - h).transpose() * trueRotation(t + h)) / (2 * h);
    s.acc = s.R.transpose() * (a - g);
    s.feet.resize(gait.legs);
    for (int l = 0; l < gait.legs; ++l) {
      const double phase = std::fmod(t / gait.period + gait.offset[l], 1.0);
      const bool stance = phase < gait.duty;
      const Eigen::Vector3d nominal_world = s.p + s.R * gait.nominal[l];
      if (stance && !was_stance[l]) foothold[l] = Eigen::Vector3d(nominal_world.x(), nominal_world.y(), nominal_world.z());
      was_stance[l] = stance;
      Eigen::Vector3d foot_world;
      if (stance) {
        foot_world = foothold[l];
      } else {
        const double u = (phase - gait.duty) / (1.0 - gait.duty);  // 0..1 through swing
        foot_world = nominal_world + Eigen::Vector3d(0, 0, 0.08 * std::sin(M_PI * u));
      }
      s.feet[l].contact = stance;
      s.feet[l].position = s.R.transpose() * (foot_world - s.p);
    }
    out.push_back(s);
  }
  // Foot velocity relative to the body, J(q) qdot = ds/dt in body axes, by
  // central differences.
  for (size_t k = 0; k < out.size(); ++k) {
    const size_t a = k > 0 ? k - 1 : k, b = k + 1 < out.size() ? k + 1 : k;
    for (int l = 0; l < gait.legs; ++l)
      out[k].feet[l].velocity = (out[b].feet[l].position - out[a].feet[l].position) / ((b - a) * dt);
  }
  return out;
}

// Adds white noise to IMU and kinematics.
inline void addNoise(std::vector<Sample>* samples, double gyro_std, double acc_std, double foot_std, unsigned seed) {
  std::mt19937 rng(seed);
  std::normal_distribution<double> n01(0.0, 1.0);
  auto vec = [&](double s) { return Eigen::Vector3d(s * n01(rng), s * n01(rng), s * n01(rng)); };
  for (Sample& s : *samples) {
    s.gyro += vec(gyro_std);
    s.acc += vec(acc_std);
    for (FootMeasurement& f : s.feet) {
      f.position += vec(foot_std);
      f.encoder_covariance = foot_std * foot_std * Eigen::Matrix3d::Identity();
    }
  }
}

}  // namespace leg_odometry::sim
