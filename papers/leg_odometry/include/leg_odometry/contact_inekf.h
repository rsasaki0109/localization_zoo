// R. Hartley, M. Ghaffari, R. M. Eustice, J. W. Grizzle, "Contact-aided
// invariant extended Kalman filtering for robot state estimation", IJRR
// 39(4), 2020 (arXiv:1904.09251).
//
// Right-invariant EKF on SE_{2+K}(3) with IMU biases ("imperfect InEKF",
// Sec. 7): linearised error dynamics eq. (28), mean propagation eq. (50),
// Phi = expm(A dt) and Q_d ~= Phi Qbar Phi^T dt (eq. 61), forward kinematic
// measurement eqs. (16)-(20) with the update of eq. (29) in Joseph form, and
// contact augmentation / marginalisation eqs. (30)-(32).
#pragma once

#include <Eigen/Dense>
#include <map>
#include <vector>

#include "leg_odometry/types.h"

namespace leg_odometry {

struct ContactInekfParams {
  LegOdometryNoise noise;  // foot_contact is Sigma^v; foot_swing is unused
  LegOdometryPrior prior;
  double gravity = 9.81;
  bool estimate_biases = true;
  // Prior variance of a newly added contact point beyond the kinematic
  // noise (eq. 32 has none).
  double new_contact_position = 0.0;
};

class ContactInekf {
 public:
  ContactInekf(int num_feet, const ContactInekfParams& params);

  void initialize(const NavState& state);
  bool initialized() const { return initialized_; }

  void predict(const Eigen::Vector3d& gyro, const Eigen::Vector3d& acc, double dt);
  void update(const std::vector<FootMeasurement>& feet);

  const NavState& state() const { return x_; }
  const Eigen::MatrixXd& covariance() const { return P_; }
  // Contact points currently in the state: foot index -> world position.
  std::map<int, Eigen::Vector3d> contacts() const;
  int dim() const { return 15 + 3 * static_cast<int>(order_.size()); }

 private:
  int idxContact(int slot) const { return 9 + 3 * slot; }
  int idxBg() const { return 9 + 3 * static_cast<int>(order_.size()); }
  int idxBa() const { return idxBg() + 3; }
  void applyCorrection(const Eigen::VectorXd& dx);

  int n_;
  ContactInekfParams params_;
  bool initialized_ = false;
  NavState x_;
  std::vector<int> order_;              // slot -> foot index
  std::vector<Eigen::Vector3d> d_;      // slot -> contact position (world)
  Eigen::MatrixXd P_;                   // [xiR xiv xip xid_1..K zeta_g zeta_a]
};

}  // namespace leg_odometry
