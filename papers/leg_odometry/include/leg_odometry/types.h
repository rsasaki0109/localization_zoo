// Shared inputs and outputs of the leg odometry filters.
#pragma once

#include <Eigen/Dense>
#include <limits>
#include <vector>

namespace leg_odometry {

// One foot at one time step, expressed in the IMU (body) frame.
struct FootMeasurement {
  bool contact = false;
  // Vector from the IMU origin to the foot contact point, IMU axes:
  // s_i = lkin_i(alpha) (Bloesch eq. 2), h_p(alpha) in Hartley et al.
  Eigen::Vector3d position = Eigen::Vector3d::Zero();
  // Encoder noise mapped through the leg Jacobian, J R_alpha J^T (m^2).
  Eigen::Matrix3d encoder_covariance = Eigen::Matrix3d::Zero();
  // Foot velocity relative to the IMU from the joint rates, J(q) qdot, IMU
  // axes.  Zero when joint velocities are not available.
  Eigen::Vector3d velocity = Eigen::Vector3d::Zero();
};

struct NavState {
  Eigen::Matrix3d R = Eigen::Matrix3d::Identity();  // body (IMU) -> world
  Eigen::Vector3d v = Eigen::Vector3d::Zero();      // world
  Eigen::Vector3d p = Eigen::Vector3d::Zero();      // world, IMU origin
  Eigen::Vector3d gyro_bias = Eigen::Vector3d::Zero();
  Eigen::Vector3d acc_bias = Eigen::Vector3d::Zero();
};

// Noise model shared by both filters.  Continuous-time densities are given
// as variances per unit time (Q), discrete ones as variances (R).
struct LegOdometryNoise {
  double gyro = 1e-4;            // Q_omega  [(rad/s)^2 s]
  double acc = 1e-1;             // Q_f      [(m/s^2)^2 s]
  double gyro_bias = 1e-10;      // Q_b_omega
  double acc_bias = 1e-10;       // Q_b_f
  double foot_contact = 1e-4;    // Q_p, foot in contact  [(m/s)^2 s]
  // Q_p, foot in swing.  Bloesch eq. 21: "infinity (or a very large
  // value)".  Infinity (default) is implemented as its limit: a swing
  // foothold is left out of the update and re-initialised from the
  // kinematics at touch-down.
  double foot_swing = std::numeric_limits<double>::infinity();
  double kinematics = 0.0;       // R_s, kinematic model error  [m^2]
  double encoder = 1e-5;         // R_alpha [rad^2]
};

struct LegOdometryPrior {
  double orientation = 1e-8;  // [rad^2]
  double velocity = 1e-8;     // [(m/s)^2]
  double position = 1e-8;     // [m^2]
  double gyro_bias = 1e-10;
  double acc_bias = 1e-10;
};

}  // namespace leg_odometry
