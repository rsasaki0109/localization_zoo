#include "leg_odometry/bloesch_ekf.h"

#include <cmath>
#include <stdexcept>

#include "leg_odometry/lie.h"

namespace leg_odometry {

Eigen::Matrix3d gammaMatrix(int n, const Eigen::Vector3d& omega, double dt) {
  // Gamma_n = sum_i dt^(i+n) / (i+n)! (omega^x)^i  (eq. 28)
  //         = dt^n sum_i W^i / (i+n)!,  W = (dt omega)^x,  W^3 = -theta^2 W.
  const Eigen::Matrix3d W = skew(omega * dt);
  const double th = (omega * dt).norm();
  const double th2 = th * th;
  double a = 0.0, b = 0.0, c = 0.0;  // coefficients of I, W, W^2
  if (th < 1e-4) {
    // Truncated series; the next terms are O(theta^2) smaller.
    static const double inv_fact[] = {1.0, 1.0, 1.0 / 2, 1.0 / 6, 1.0 / 24, 1.0 / 120, 1.0 / 720, 1.0 / 5040};
    a = inv_fact[n];
    b = inv_fact[n + 1] - th2 * inv_fact[n + 3];
    c = inv_fact[n + 2] - th2 * inv_fact[n + 4];
  } else {
    const double s = std::sin(th), co = std::cos(th);
    switch (n) {
      case 0: a = 1.0; b = s / th; c = (1.0 - co) / th2; break;
      case 1: a = 1.0; b = (1.0 - co) / th2; c = (th - s) / (th2 * th); break;
      case 2: a = 0.5; b = (th - s) / (th2 * th); c = (0.5 * th2 + co - 1.0) / (th2 * th2); break;
      case 3: a = 1.0 / 6.0; b = (0.5 * th2 + co - 1.0) / (th2 * th2); c = (th2 * th / 6.0 - th + s) / (th2 * th2 * th); break;
      default: throw std::invalid_argument("gammaMatrix: n must be 0..3");
    }
  }
  return std::pow(dt, n) * (a * Eigen::Matrix3d::Identity() + b * W + c * W * W);
}

BloeschEkf::BloeschEkf(int num_feet, const BloeschEkfParams& params)
    : n_(num_feet), params_(params), p_(num_feet), contact_(num_feet, false), p_star_(num_feet) {
  if (num_feet < 1) throw std::invalid_argument("BloeschEkf: need at least one foot");
}

void BloeschEkf::initialize(const NavState& state, const std::vector<FootMeasurement>& feet) {
  if (static_cast<int>(feet.size()) != n_) throw std::invalid_argument("BloeschEkf::initialize: wrong foot count");
  x_ = state;
  if (!params_.estimate_biases) {
    x_.gyro_bias.setZero();
    x_.acc_bias.setZero();
  }
  const LegOdometryPrior& pr = params_.prior;
  Eigen::MatrixXd P0 = Eigen::MatrixXd::Zero(dim(), dim());
  P0.block<3, 3>(kR, kR).diagonal().setConstant(pr.position);
  P0.block<3, 3>(kV, kV).diagonal().setConstant(pr.velocity);
  P0.block<3, 3>(kPhi, kPhi).diagonal().setConstant(pr.orientation);
  P0.block<3, 3>(idxBf(), idxBf()).diagonal().setConstant(params_.estimate_biases ? pr.acc_bias : 0.0);
  P0.block<3, 3>(idxBw(), idxBw()).diagonal().setConstant(params_.estimate_biases ? pr.gyro_bias : 0.0);
  // p_i = r + R s_i  =>  dp_i = dr - R s_i^x dphi + R n_i.
  Eigen::MatrixXd G = Eigen::MatrixXd::Identity(dim(), dim());
  for (int i = 0; i < n_; ++i) {
    p_[i] = x_.p + x_.R * feet[i].position;
    p_star_[i] = p_[i];
    contact_[i] = feet[i].contact;
    G.block<3, 3>(idxFoot(i), idxFoot(i)).setZero();
    G.block<3, 3>(idxFoot(i), kR).setIdentity();
    G.block<3, 3>(idxFoot(i), kPhi) = -x_.R * skew(feet[i].position);
  }
  P_ = G * P0 * G.transpose();
  for (int i = 0; i < n_; ++i) {
    const Eigen::Matrix3d Ri =
        params_.noise.kinematics * Eigen::Matrix3d::Identity() + feet[i].encoder_covariance;
    P_.block<3, 3>(idxFoot(i), idxFoot(i)) += x_.R * Ri * x_.R.transpose();
  }
  have_prior_ = false;
  initialized_ = true;
}

Eigen::MatrixXd BloeschEkf::unobservableBasis(const Eigen::Vector3d& r, const Eigen::Vector3d& v,
                                              const Eigen::Matrix3d& R) const {
  Eigen::MatrixXd U = Eigen::MatrixXd::Zero(dim(), 4);
  const Eigen::Vector3d z = Eigen::Vector3d::UnitZ();
  for (int d = 0; d < 3; ++d) {
    U.block<3, 1>(kR, d) = Eigen::Vector3d::Unit(d);
    for (int i = 0; i < n_; ++i) U.block<3, 1>(idxFoot(i), d) = Eigen::Vector3d::Unit(d);
  }
  U.block<3, 1>(kR, 3) = z.cross(r);
  U.block<3, 1>(kV, 3) = z.cross(v);
  U.block<3, 1>(kPhi, 3) = R.transpose() * z;
  for (int i = 0; i < n_; ++i) U.block<3, 1>(idxFoot(i), 3) = z.cross(p_[i]);
  return U;
}

void BloeschEkf::predict(const Eigen::Vector3d& gyro, const Eigen::Vector3d& acc, double dt) {
  if (!initialized_) throw std::logic_error("BloeschEkf::predict before initialize");
  if (!(dt > 0.0)) return;
  const LegOdometryNoise& nz = params_.noise;
  const Eigen::Vector3d g(0.0, 0.0, -params_.gravity);
  const Eigen::Vector3d f_hat = acc - x_.acc_bias;     // eq. 36
  const Eigen::Vector3d w_hat = gyro - x_.gyro_bias;   // eq. 37
  const Eigen::Matrix3d R_post = x_.R;

  // Mean (eqs. 30-35); zero-order hold, incremental rotation neglected.
  const Eigen::Vector3d a = R_post * f_hat + g;
  const Eigen::Vector3d r_new = x_.p + dt * x_.v + 0.5 * dt * dt * a;
  const Eigen::Vector3d v_new = x_.v + dt * a;
  const Eigen::Matrix3d R_new = R_post * expSO3(dt * w_hat);

  // Linearisation quantities.
  Eigen::Matrix3d R_lin = R_post;
  Eigen::Vector3d f1 = f_hat, f2 = f_hat, w_lin = w_hat;
  if (params_.observability_constrained && !params_.oc_projection && have_prior_) {
    // eqs. 75, 77-79: a priori states at k and k+1 and the IMU readings that
    // would join them exactly.
    R_lin = R_star_;
    f1 = R_star_.transpose() * ((r_new - r_star_ - dt * v_star_) / (0.5 * dt * dt) - g);
    f2 = R_star_.transpose() * ((v_new - v_star_) / dt - g);
    w_lin = logSO3(R_star_.transpose() * R_new) / dt;
  }

  // F_k (eq. 44).
  const int N = dim();
  Eigen::MatrixXd F = Eigen::MatrixXd::Identity(N, N);
  F.block<3, 3>(kR, kV) = dt * Eigen::Matrix3d::Identity();
  F.block<3, 3>(kR, kPhi) = -0.5 * dt * dt * R_lin * skew(f1);
  F.block<3, 3>(kV, kPhi) = -dt * R_lin * skew(f2);
  F.block<3, 3>(kPhi, kPhi) = gammaMatrix(0, w_lin, dt).transpose();
  if (params_.estimate_biases) {
    F.block<3, 3>(kR, idxBf()) = -0.5 * dt * dt * R_lin;
    F.block<3, 3>(kV, idxBf()) = -dt * R_lin;
    F.block<3, 3>(kPhi, idxBw()) = -gammaMatrix(1, w_lin, dt).transpose();
  }

  // Q_k (eq. 44, bottom), with the a posteriori rotation and rate.
  const double Qf = nz.acc, Qw = nz.gyro;
  const double Qbf = params_.estimate_biases ? nz.acc_bias : 0.0;
  const Eigen::Matrix3d I3 = Eigen::Matrix3d::Identity();
  const Eigen::Matrix3d G2 = gammaMatrix(2, w_hat, dt);
  const Eigen::Matrix3d G3 = gammaMatrix(3, w_hat, dt);
  const double Qbw = params_.estimate_biases ? nz.gyro_bias : 0.0;
  const double dt2 = dt * dt, dt3 = dt2 * dt, dt4 = dt3 * dt, dt5 = dt4 * dt;
  Eigen::MatrixXd Q = Eigen::MatrixXd::Zero(N, N);
  Q.block<3, 3>(kR, kR) = (dt3 / 3.0 * Qf + dt5 / 20.0 * Qbf) * I3;
  Q.block<3, 3>(kR, kV) = (dt2 / 2.0 * Qf + dt4 / 8.0 * Qbf) * I3;
  Q.block<3, 3>(kV, kR) = Q.block<3, 3>(kR, kV);
  Q.block<3, 3>(kV, kV) = (dt * Qf + dt3 / 3.0 * Qbf) * I3;
  Q.block<3, 3>(kPhi, kPhi) = dt * Qw * I3 + (G3 + G3.transpose()) * Qbw;
  for (int i = 0; i < n_; ++i) {
    const double qp = contact_[i] ? nz.foot_contact : (std::isinf(nz.foot_swing) ? 0.0 : nz.foot_swing);  // eq. 21
    Q.block<3, 3>(idxFoot(i), idxFoot(i)) = dt * qp * R_post * R_post.transpose();
  }
  Q.block<3, 3>(kR, idxBf()) = -dt3 / 6.0 * Qbf * R_post;
  Q.block<3, 3>(kV, idxBf()) = -dt2 / 2.0 * Qbf * R_post;
  Q.block<3, 3>(idxBf(), kR) = Q.block<3, 3>(kR, idxBf()).transpose();
  Q.block<3, 3>(idxBf(), kV) = Q.block<3, 3>(kV, idxBf()).transpose();
  Q.block<3, 3>(kPhi, idxBw()) = -G2.transpose() * Qbw;
  Q.block<3, 3>(idxBw(), kPhi) = Q.block<3, 3>(kPhi, idxBw()).transpose();
  Q.block<3, 3>(idxBf(), idxBf()) = dt * Qbf * I3;
  Q.block<3, 3>(idxBw(), idxBw()) = dt * Qbw * I3;

  if (params_.oc_projection) {
    // Huang et al. 2010: F* = argmin |F* - F| s.t. F* U_k = U_{k+1}.
    // U_k at the a priori estimate of step k, as Huang et al. do; the
    // update in between must not move the basis.
    const Eigen::MatrixXd Uk = U_prior_.rows() == dim() ? U_prior_ : unobservableBasis(x_.p, x_.v, R_post);
    const Eigen::MatrixXd Uk1 = unobservableBasis(r_new, v_new, R_new);
    const Eigen::Matrix4d G = (Uk.transpose() * Uk).inverse();
    F -= (F * Uk - Uk1) * G * Uk.transpose();
    U_prior_ = Uk1;
  }

  P_ = F * P_ * F.transpose() + Q;  // eq. 45
  P_ = 0.5 * (P_ + P_.transpose());

  x_.p = r_new;
  x_.v = v_new;
  x_.R = R_new;
  r_star_ = r_new;
  v_star_ = v_new;
  R_star_ = R_new;
  have_prior_ = true;
}

void BloeschEkf::resetFoot(int i, const FootMeasurement& foot) {
  // Limit of an infinite foothold variance: forget the old foothold and
  // place it at r + R s_i with the covariance that follows from r, phi and
  // the kinematic noise.
  const int N = dim();
  Eigen::MatrixXd G = Eigen::MatrixXd::Zero(3, N);
  G.block<3, 3>(0, kR).setIdentity();
  G.block<3, 3>(0, kPhi) = -x_.R * skew(foot.position);
  const Eigen::MatrixXd cross = G * P_;  // 3 x N, before overwriting
  p_[i] = x_.p + x_.R * foot.position;
  P_.middleRows(idxFoot(i), 3) = cross;
  P_.middleCols(idxFoot(i), 3) = cross.transpose();
  const Eigen::Matrix3d Ri = params_.noise.kinematics * Eigen::Matrix3d::Identity() + foot.encoder_covariance;
  P_.block<3, 3>(idxFoot(i), idxFoot(i)) = G * P_ * G.transpose() + x_.R * Ri * x_.R.transpose();
}

void BloeschEkf::update(const std::vector<FootMeasurement>& feet) {
  if (!initialized_) throw std::logic_error("BloeschEkf::update before initialize");
  if (static_cast<int>(feet.size()) != n_) throw std::invalid_argument("BloeschEkf::update: wrong foot count");
  const bool infinite_swing = std::isinf(params_.noise.foot_swing);
  for (int i = 0; i < n_; ++i) {
    const bool touchdown = feet[i].contact && !contact_[i];
    if (infinite_swing && touchdown) resetFoot(i, feet[i]);
    // eq. 76: a foothold is linearised at its first estimate after the last
    // touch-down event l_i.  With a finite swing noise the swing foothold is
    // measured, and is linearised at its current estimate until touch-down.
    if (touchdown || (!infinite_swing && !feet[i].contact)) p_star_[i] = p_[i];
    contact_[i] = feet[i].contact;
  }
  const bool oc = params_.observability_constrained && !params_.oc_projection && have_prior_;
  const Eigen::Matrix3d R_lin = oc ? R_star_ : x_.R;
  const Eigen::Vector3d r_lin = oc ? r_star_ : x_.p;

  lin_.r = r_lin;
  lin_.v = oc ? v_star_ : x_.v;
  lin_.R = R_lin;
  lin_.p.resize(n_);
  for (int i = 0; i < n_; ++i) lin_.p[i] = oc ? p_star_[i] : p_[i];

  // With infinite swing noise a swing foot carries no information and is
  // left out; otherwise all N feet are stacked (eq. 46).
  std::vector<int> used;
  for (int i = 0; i < n_; ++i)
    if (feet[i].contact || !infinite_swing) used.push_back(i);
  // A touch-down reset moved a foothold: rebuild U at the a priori state.
  if (params_.oc_projection) U_prior_ = unobservableBasis(x_.p, x_.v, x_.R);
  if (used.empty()) return;
  const int N = dim(), M = 3 * static_cast<int>(used.size());
  Eigen::MatrixXd H = Eigen::MatrixXd::Zero(M, N);
  Eigen::MatrixXd Rm = Eigen::MatrixXd::Zero(M, M);
  Eigen::VectorXd y(M);
  const Eigen::Matrix3d C = x_.R.transpose();
  const Eigen::Matrix3d C_lin = R_lin.transpose();
  for (int m = 0; m < static_cast<int>(used.size()); ++m) {
    const int i = used[m];
    y.segment<3>(3 * m) = feet[i].position - C * (p_[i] - x_.p);  // eq. 46
    const Eigen::Vector3d p_lin = oc ? p_star_[i] : p_[i];
    H.block<3, 3>(3 * m, kR) = -C_lin;                              // eq. 47
    H.block<3, 3>(3 * m, kPhi) = skew(C_lin * (p_lin - r_lin));
    H.block<3, 3>(3 * m, idxFoot(i)) = C_lin;
    Rm.block<3, 3>(3 * m, 3 * m) =
        params_.noise.kinematics * Eigen::Matrix3d::Identity() + feet[i].encoder_covariance;  // eq. 25
  }
  if (params_.oc_projection) {
    // Huang et al. 2010: H* = argmin |H* - H| s.t. H* U = 0.
    H -= H * U_prior_ * (U_prior_.transpose() * U_prior_).inverse() * U_prior_.transpose();
  }
  const Eigen::MatrixXd S = H * P_ * H.transpose() + Rm;                    // eq. 49
  const Eigen::MatrixXd K = P_ * H.transpose() * S.ldlt().solve(Eigen::MatrixXd::Identity(M, M));  // eq. 50
  Eigen::VectorXd dx = K * y;                                               // eq. 51
  P_ = (Eigen::MatrixXd::Identity(N, N) - K * H) * P_;                       // eq. 52
  P_ = 0.5 * (P_ + P_.transpose());
  if (!params_.estimate_biases) {
    dx.segment<6>(idxBf()).setZero();
    P_.middleRows(idxBf(), 6).setZero();
    P_.middleCols(idxBf(), 6).setZero();
  }

  x_.p += dx.segment<3>(kR);
  x_.v += dx.segment<3>(kV);
  x_.R = x_.R * expSO3(dx.segment<3>(kPhi));  // eq. 53: q+ = zeta(dphi) (x) q-
  for (int i = 0; i < n_; ++i) p_[i] += dx.segment<3>(idxFoot(i));
  x_.acc_bias += dx.segment<3>(idxBf());
  x_.gyro_bias += dx.segment<3>(idxBw());
}

}  // namespace leg_odometry
