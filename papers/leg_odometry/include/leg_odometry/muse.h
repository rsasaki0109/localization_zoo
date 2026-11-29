// Y. Nistico, J. C. V. Soares, L. Amatucci, G. Fink, C. Semini, "MUSE: A
// Real-Time Multi-Sensor State Estimator for Quadruped Robots", IEEE RA-L
// 10(5), 2025 (arXiv 2503.12101).  Proprioceptive mode (P-MUSE).
//
// Written from the paper.  Values the paper does not give are taken from the
// configuration of the authors' public code (iit-DLSLab/muse, branch main,
// BSD-3-Clause, the ANYmal defaults; read 2026-11-29); its code was not
// copied.  Pipeline per IMU sample:
// - attitude: nonlinear observer (NLO, Grip et al. 2015) giving xbar, and an
//   exogenous Kalman filter (XKF, eq. 6) linearised about xbar;
// - leg odometry: base velocity -(J q_dot + w x r) averaged over the stance
//   legs (eqs. 3-4);
// - sensor fusion: linear KF on [p; v] in the world frame driven by the
//   rotated specific force (eqs. 7-9), updated with the leg velocity rotated
//   into the world (H = [0 I], eq. 10 without the exteroceptive rows).
// Not available here: contact from the dynamics (eqs. 1-2; the dataset's
// contact flags are used, as for the other filters) and the slip detection
// of eq. 5 (needs the controller's desired foot velocities; the public code
// does not implement it either).  This is "P-MUSE no SD" of the paper.
#pragma once

#include <Eigen/Dense>
#include <vector>

#include "leg_odometry/types.h"

namespace leg_odometry {

struct MuseParams {
  double gravity = 9.81;
  // NLO gains (muse main config/attitude_plugin.yaml: kp 10, ki 0.02).  The
  // bias gain is kp * ki as in that code.
  double nlo_kp = 10.0;  // [1/s]
  double nlo_ki = 0.02;  // [-]
  // XKF (same file): initial covariance, process noise, accelerometer
  // direction noise; diagonal, per step (Q is applied as Gamma Q Gamma^T
  // with Gamma = G dt, as the code's Van Loan discretisation does).
  double xkf_p0 = 1e-12;
  double xkf_q = 1e-15;
  double xkf_r_acc = 1e-10;  // [unit vector^2]
  // Pseudo-magnetometer (eq. 6 measurement m_b).  The paper takes it from
  // the camera / LiDAR orientation and does not say what P-MUSE uses; the
  // public code uses the XKF's own previous estimate, m_b = R_hat^T m_n,
  // with m_n = [1 1 1]/sqrt(3) (attitude_plugin.yaml).  It feeds the second
  // and third vector pairs of the NLO and the XKF measurement, and holds
  // the yaw of the two estimates together.  Set use_pseudo_magnetometer =
  // false for the accelerometer-only reading of the paper.
  bool use_pseudo_magnetometer = true;
  double xkf_r_mag = 1e-10;  // [unit vector^2]
  // Fusion KF (muse main config/sensor_fusion.yaml).
  Eigen::Vector3d fusion_p0_pos = Eigen::Vector3d::Constant(1e-8);
  Eigen::Vector3d fusion_p0_vel = Eigen::Vector3d(1e-13, 1e-13, 1e-12);
  Eigen::Vector3d fusion_q_pos = Eigen::Vector3d::Constant(1e-8);
  Eigen::Vector3d fusion_q_vel = Eigen::Vector3d(1e-13, 1e-13, 1e-12);
  Eigen::Vector3d fusion_r_vel = Eigen::Vector3d(5e-16, 5e-16, 5e-14);  // R1 [(m/s)^2]
  // The paper does not say what happens without a stance leg.  Default: no
  // update.  Not in the paper: true fuses a zero velocity, as the public
  // code does (it divides the empty sum by n + 1e-5).
  bool zero_stance_update = false;
};

class Muse {
 public:
  Muse(int num_feet, const MuseParams& params);

  // R, v and p of the state are used; the gyro bias starts at zero.
  void initialize(const NavState& state);

  // One IMU sample held over dt, then the kinematics measured at the end of
  // the interval.  gyro_now is the angular rate used in eq. 3 (the newest
  // sample).
  void step(const Eigen::Vector3d& gyro, const Eigen::Vector3d& acc, double dt,
            const std::vector<FootMeasurement>& feet, const Eigen::Vector3d& gyro_now);

  // R and gyro_bias from the XKF, p and v from the fusion KF.
  const NavState& state() const { return state_; }
  const Eigen::Matrix3d& nloRotation() const { return R_bar_; }
  const Eigen::Vector3d& nloBias() const { return b_bar_; }
  const Eigen::Matrix<double, 6, 6>& attitudeCovariance() const { return P_att_; }
  // Leg-odometry velocity of the last step (IMU frame) and its stance count.
  const Eigen::Vector3d& legVelocity() const { return leg_velocity_; }
  int stanceLegs() const { return stance_; }

  // Eqs. 3-4: mean over stance legs of -(J q_dot + w x r), IMU frame.
  // Returns the number of stance legs; v is zero when there is none.
  static int legOdometryVelocity(const std::vector<FootMeasurement>& feet, const Eigen::Vector3d& gyro,
                                 Eigen::Vector3d* v);

 private:
  void attitudeStep(const Eigen::Vector3d& gyro, const Eigen::Vector3d& acc, double dt);
  void fusionStep(const Eigen::Vector3d& acc, double dt, const std::vector<FootMeasurement>& feet,
                  const Eigen::Vector3d& gyro_now);

  int n_;
  MuseParams params_;
  NavState state_;
  // NLO estimate xbar.
  Eigen::Matrix3d R_bar_ = Eigen::Matrix3d::Identity();
  Eigen::Vector3d b_bar_ = Eigen::Vector3d::Zero();
  Eigen::Matrix3d R_hat_prev_ = Eigen::Matrix3d::Identity();
  // XKF covariance of [dtheta (right perturbation); db].
  Eigen::Matrix<double, 6, 6> P_att_;
  // Fusion KF covariance of [p; v].
  Eigen::Matrix<double, 6, 6> P_fus_;
  Eigen::Vector3d leg_velocity_ = Eigen::Vector3d::Zero();
  int stance_ = 0;
};

}  // namespace leg_odometry
