// M. Bloesch, M. Hutter, M. A. Hoepflinger, S. Leutenegger, C. Gehring,
// C. D. Remy, R. Siegwart, "State Estimation for Legged Robots - Consistent
// Fusion of Leg Kinematics and IMU", RSS 2012.
//
// Quaternion EKF with all N foot positions in the state (eq. 8), first-order
// discretisation with the Gamma_n series (eqs. 28-45), the stacked leg
// kinematics measurement (eqs. 46-53), and the observability constrained
// linearisation of Section IV-B (eqs. 71-79).
#pragma once

#include <Eigen/Dense>
#include <vector>

#include "leg_odometry/types.h"

namespace leg_odometry {

struct BloeschEkfParams {
  LegOdometryNoise noise;
  LegOdometryPrior prior;
  double gravity = 9.81;
  // Section IV-B: evaluate F_k and H_k at the observability constrained
  // linearisation points (eqs. 71-79).  Off gives the plain EKF of III-D.
  bool observability_constrained = true;
  // Not in the paper; default off.  Enforce the same constraint the way
  // Huang, Mourikis and Roumeliotis do (IJRR 29(5), 2010, which the paper
  // cites in Sec. IV-B): evaluate F_k and H_k at the latest estimates, then
  // replace them by the closest matrices (Frobenius norm) that satisfy
  // F_k U_k = U_{k+1} and H_k U_{k+1} = 0, with U the unobservable
  // directions of eq. 66.  This avoids the 2/dt^2 amplification of the
  // update in f*_{k,1} (eq. 77).  Overrides observability_constrained.
  bool oc_projection = false;
  // "the estimation of the accelerometer and gyroscope biases can be enabled
  // or disabled at runtime" (Sec. IV-A).
  bool estimate_biases = true;
};

class BloeschEkf {
 public:
  BloeschEkf(int num_feet, const BloeschEkfParams& params);

  void initialize(const NavState& state, const std::vector<FootMeasurement>& feet);
  bool initialized() const { return initialized_; }

  // Prediction step (eqs. 30-45) with the IMU sample held over dt.
  void predict(const Eigen::Vector3d& gyro, const Eigen::Vector3d& acc, double dt);
  // Update step (eqs. 46-53) with all feet; the contact flag only selects
  // the foot process noise (eq. 21) used by the next prediction.
  void update(const std::vector<FootMeasurement>& feet);

  const NavState& state() const { return x_; }
  const std::vector<Eigen::Vector3d>& feet() const { return p_; }
  const Eigen::MatrixXd& covariance() const { return P_; }
  int numFeet() const { return n_; }

  // Linearisation point of the last update (eqs. 75-76 when the
  // observability constraint is on; the a priori estimate otherwise).
  struct LinearizationPoint {
    Eigen::Vector3d r, v;
    Eigen::Matrix3d R;
    std::vector<Eigen::Vector3d> p;
  };
  const LinearizationPoint& linearizationPoint() const { return lin_; }

  // Error-state indices.
  static constexpr int kR = 0, kV = 3, kPhi = 6, kP = 9;
  int idxFoot(int i) const { return kP + 3 * i; }
  int idxBf() const { return kP + 3 * n_; }
  int idxBw() const { return kP + 3 * n_ + 3; }
  int dim() const { return 15 + 3 * n_; }

 private:
  void resetFoot(int i, const FootMeasurement& foot);
  // Columns: translation x, y, z of the world frame; rotation about gravity
  // (eq. 66), at the given state.
  Eigen::MatrixXd unobservableBasis(const Eigen::Vector3d& r, const Eigen::Vector3d& v,
                                    const Eigen::Matrix3d& R) const;

  int n_;
  BloeschEkfParams params_;
  bool initialized_ = false;
  NavState x_;
  std::vector<Eigen::Vector3d> p_;
  Eigen::MatrixXd P_;
  std::vector<bool> contact_;

  // Observability constrained linearisation points (eqs. 75-76): the
  // a priori estimate at k, and the foothold estimate at touch-down.
  bool have_prior_ = false;
  Eigen::Vector3d r_star_, v_star_;
  Eigen::Matrix3d R_star_;
  std::vector<Eigen::Vector3d> p_star_;
  LinearizationPoint lin_;
  // oc_projection: U at the a priori state of the last update.
  Eigen::MatrixXd U_prior_;
};

// Gamma_n of eq. (28) for n = 0..3, closed form.
Eigen::Matrix3d gammaMatrix(int n, const Eigen::Vector3d& omega, double dt);

}  // namespace leg_odometry
