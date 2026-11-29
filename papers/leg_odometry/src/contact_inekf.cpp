#include "leg_odometry/contact_inekf.h"

#include <algorithm>
#include <stdexcept>

#include "leg_odometry/lie.h"

namespace leg_odometry {

namespace {

// Gamma_n(phi) of eq. (49): gammaMatrix(n, omega, dt) / dt^n with phi = omega dt.
Eigen::Matrix3d gammaPhi(int n, const Eigen::Vector3d& phi) {
  const double th = phi.norm();
  const Eigen::Matrix3d W = skew(phi);
  const Eigen::Matrix3d I = Eigen::Matrix3d::Identity();
  if (th < 1e-4) {
    if (n == 0) return I + W + 0.5 * W * W;
    if (n == 1) return I + 0.5 * W + W * W / 6.0;
    return 0.5 * I + W / 6.0 + W * W / 24.0;
  }
  const double s = std::sin(th), c = std::cos(th), th2 = th * th;
  if (n == 0) return I + s / th * W + (1.0 - c) / th2 * W * W;
  if (n == 1) return I + (1.0 - c) / th2 * W + (th - s) / (th2 * th) * W * W;
  return 0.5 * I + (th - s) / (th2 * th) * W + (th2 + 2.0 * c - 2.0) / (2.0 * th2 * th2) * W * W;
}

Eigen::MatrixXd expmSeries(const Eigen::MatrixXd& M) {
  // A dt is small (IMU rate) and nearly nilpotent; a 6th order series is
  // exact to machine precision for the bias-free blocks.
  Eigen::MatrixXd result = Eigen::MatrixXd::Identity(M.rows(), M.cols());
  Eigen::MatrixXd term = result;
  for (int k = 1; k <= 6; ++k) {
    term = term * M / static_cast<double>(k);
    result += term;
  }
  return result;
}

}  // namespace

ContactInekf::ContactInekf(int num_feet, const ContactInekfParams& params) : n_(num_feet), params_(params) {
  if (num_feet < 1) throw std::invalid_argument("ContactInekf: need at least one foot");
}

void ContactInekf::initialize(const NavState& state) {
  x_ = state;
  if (!params_.estimate_biases) {
    x_.gyro_bias.setZero();
    x_.acc_bias.setZero();
  }
  order_.clear();
  d_.clear();
  P_ = Eigen::MatrixXd::Zero(15, 15);
  const LegOdometryPrior& pr = params_.prior;
  P_.block<3, 3>(0, 0).diagonal().setConstant(pr.orientation);
  P_.block<3, 3>(3, 3).diagonal().setConstant(pr.velocity);
  P_.block<3, 3>(6, 6).diagonal().setConstant(pr.position);
  P_.block<3, 3>(9, 9).diagonal().setConstant(params_.estimate_biases ? pr.gyro_bias : 0.0);
  P_.block<3, 3>(12, 12).diagonal().setConstant(params_.estimate_biases ? pr.acc_bias : 0.0);
  // The prior is given in the body-perturbation sense for v and p as well;
  // for small attitude prior the right-invariant covariance is the same.
  initialized_ = true;
}

std::map<int, Eigen::Vector3d> ContactInekf::contacts() const {
  std::map<int, Eigen::Vector3d> out;
  for (size_t s = 0; s < order_.size(); ++s) out[order_[s]] = d_[s];
  return out;
}

void ContactInekf::predict(const Eigen::Vector3d& gyro, const Eigen::Vector3d& acc, double dt) {
  if (!initialized_) throw std::logic_error("ContactInekf::predict before initialize");
  if (!(dt > 0.0)) return;
  const LegOdometryNoise& nz = params_.noise;
  const Eigen::Vector3d g(0.0, 0.0, -params_.gravity);
  const Eigen::Vector3d w = gyro - x_.gyro_bias;
  const Eigen::Vector3d a = acc - x_.acc_bias;
  const Eigen::Matrix3d R = x_.R;
  const int K = static_cast<int>(order_.size());
  const int N = dim();

  // eq. (28): right-invariant error dynamics with biases.
  Eigen::MatrixXd A = Eigen::MatrixXd::Zero(N, N);
  A.block<3, 3>(3, 0) = skew(g);
  A.block<3, 3>(6, 3) = Eigen::Matrix3d::Identity();
  if (params_.estimate_biases) {
    A.block<3, 3>(0, idxBg()) = -R;
    A.block<3, 3>(3, idxBg()) = -skew(x_.v) * R;
    A.block<3, 3>(6, idxBg()) = -skew(x_.p) * R;
    for (int s = 0; s < K; ++s) A.block<3, 3>(idxContact(s), idxBg()) = -skew(d_[s]) * R;
    A.block<3, 3>(3, idxBa()) = -R;
  }
  if (params_.kaist_position_terms) A.block<3, 3>(6, 0) = 0.5 * skew(g) * dt;
  const Eigen::MatrixXd Phi = params_.first_order_discretisation
                                  ? Eigen::MatrixXd(Eigen::MatrixXd::Identity(N, N) + A * dt)
                                  : expmSeries(A * dt);

  // Qbar = [Ad_X 0; 0 I] Cov(w) [Ad_X 0; 0 I]^T, Cov(w) in the body frame.
  Eigen::MatrixXd Qc = Eigen::MatrixXd::Zero(N, N);
  Qc.block<3, 3>(0, 0).diagonal().setConstant(nz.gyro);
  Qc.block<3, 3>(3, 3).diagonal().setConstant(nz.acc);
  if (params_.kaist_position_terms) Qc.block<3, 3>(6, 6).diagonal().setConstant(nz.acc * 0.5 * dt * dt);
  for (int s = 0; s < K; ++s) Qc.block<3, 3>(idxContact(s), idxContact(s)).diagonal().setConstant(nz.foot_contact);
  if (params_.estimate_biases) {
    Qc.block<3, 3>(idxBg(), idxBg()).diagonal().setConstant(nz.gyro_bias);
    Qc.block<3, 3>(idxBa(), idxBa()).diagonal().setConstant(nz.acc_bias);
  }
  Eigen::MatrixXd Adj = Eigen::MatrixXd::Identity(N, N);
  Adj.block<3, 3>(0, 0) = R;
  Adj.block<3, 3>(3, 0) = skew(x_.v) * R;
  Adj.block<3, 3>(3, 3) = R;
  Adj.block<3, 3>(6, 0) = skew(x_.p) * R;
  Adj.block<3, 3>(6, 6) = R;
  for (int s = 0; s < K; ++s) {
    Adj.block<3, 3>(idxContact(s), 0) = skew(d_[s]) * R;
    Adj.block<3, 3>(idxContact(s), idxContact(s)) = R;
  }
  const Eigen::MatrixXd PhiAdj = params_.first_order_discretisation ? Adj : Eigen::MatrixXd(Phi * Adj);
  const Eigen::MatrixXd Qd = PhiAdj * Qc * PhiAdj.transpose() * dt;  // eq. (61)
  P_ = Phi * P_ * Phi.transpose() + Qd;                                // eq. (51)
  P_ = 0.5 * (P_ + P_.transpose());

  // eq. (50): mean propagation, contacts and biases constant (eq. 47).
  const Eigen::Vector3d phi = w * dt;
  const Eigen::Matrix3d G0 = gammaPhi(0, phi), G1 = gammaPhi(1, phi), G2 = gammaPhi(2, phi);
  if (params_.euler_mean) {
    const Eigen::Vector3d acc_w = R * a + g;
    x_.p = x_.p + x_.v * dt + 0.5 * acc_w * dt * dt;
    x_.v = x_.v + acc_w * dt;
  } else {
    x_.p = x_.p + x_.v * dt + R * G2 * a * dt * dt + 0.5 * g * dt * dt;
    x_.v = x_.v + R * G1 * a * dt + g * dt;
  }
  x_.R = R * G0;
}

void ContactInekf::applyCorrection(const Eigen::VectorXd& dx) {
  // X+ = exp(dxi) X (eq. 29), exp of eq. (66); theta+ = theta + dzeta.
  const Eigen::Vector3d phi = dx.segment<3>(0);
  const Eigen::Matrix3d G0 = gammaPhi(0, phi), G1 = gammaPhi(1, phi);
  x_.R = G0 * x_.R;
  x_.v = G0 * x_.v + G1 * dx.segment<3>(3);
  x_.p = G0 * x_.p + G1 * dx.segment<3>(6);
  for (size_t s = 0; s < order_.size(); ++s) d_[s] = G0 * d_[s] + G1 * dx.segment<3>(idxContact(static_cast<int>(s)));
  if (params_.estimate_biases) {
    x_.gyro_bias += dx.segment<3>(idxBg());
    x_.acc_bias += dx.segment<3>(idxBa());
  }
}

void ContactInekf::update(const std::vector<FootMeasurement>& feet) {
  if (!initialized_) throw std::logic_error("ContactInekf::update before initialize");
  if (static_cast<int>(feet.size()) != n_) throw std::invalid_argument("ContactInekf::update: wrong foot count");
  const LegOdometryNoise& nz = params_.noise;
  const Eigen::Matrix3d R_pre = x_.R;

  // 1. Correct with every foot that is in contact and already in the state.
  std::vector<int> slots;
  for (size_t s = 0; s < order_.size(); ++s)
    if (feet[order_[s]].contact) slots.push_back(static_cast<int>(s));
  if (!slots.empty()) {
    const int N = dim(), M = 3 * static_cast<int>(slots.size());
    Eigen::MatrixXd H = Eigen::MatrixXd::Zero(M, N);
    Eigen::MatrixXd Nm = Eigen::MatrixXd::Zero(M, M);
    Eigen::VectorXd z(M);
    for (int m = 0; m < static_cast<int>(slots.size()); ++m) {
      const int s = slots[m];
      const FootMeasurement& f = feet[order_[s]];
      H.block<3, 3>(3 * m, 6) = -Eigen::Matrix3d::Identity();             // eq. (20)
      H.block<3, 3>(3 * m, idxContact(s)) = Eigen::Matrix3d::Identity();
      const Eigen::Matrix3d cov = f.encoder_covariance + nz.kinematics * Eigen::Matrix3d::Identity();
      Nm.block<3, 3>(3 * m, 3 * m) = x_.R * cov * x_.R.transpose();
      z.segment<3>(3 * m) = x_.R * f.position + x_.p - d_[s];             // Pi X Y
    }
    const Eigen::MatrixXd S = H * P_ * H.transpose() + Nm;
    const Eigen::MatrixXd K = P_ * H.transpose() * S.ldlt().solve(Eigen::MatrixXd::Identity(M, M));
    applyCorrection(K * z);
    const Eigen::MatrixXd IKH = Eigen::MatrixXd::Identity(N, N) - K * H;
    P_ = IKH * P_ * IKH.transpose() + K * Nm * K.transpose();  // Joseph form
    P_ = 0.5 * (P_ + P_.transpose());
  }

  // 2. Marginalise contacts that ended (eq. 30).
  for (int s = static_cast<int>(order_.size()) - 1; s >= 0; --s) {
    if (feet[order_[s]].contact) continue;
    const int N = dim();
    std::vector<int> keep;
    for (int i = 0; i < N; ++i)
      if (i < idxContact(s) || i >= idxContact(s) + 3) keep.push_back(i);
    Eigen::MatrixXd Pn(keep.size(), keep.size());
    for (size_t r = 0; r < keep.size(); ++r)
      for (size_t c = 0; c < keep.size(); ++c) Pn(r, c) = P_(keep[r], keep[c]);
    P_ = Pn;
    order_.erase(order_.begin() + s);
    d_.erase(d_.begin() + s);
  }

  // 3. Augment new contacts (eqs. 31-32): d = p + R h_p, xi_d = xi_p.
  for (int i = 0; i < n_; ++i) {
    if (!feet[i].contact) continue;
    if (std::find(order_.begin(), order_.end(), i) != order_.end()) continue;
    const int N = dim();
    const int ins = idxBg();  // contacts sit before the biases
    Eigen::MatrixXd F = Eigen::MatrixXd::Zero(N + 3, N);
    for (int r = 0, c = 0; r < N + 3; ++r) {
      if (r >= ins && r < ins + 3) {
        F(r, 6 + (r - ins)) = 1.0;  // copy xi_p
        continue;
      }
      F(r, c++) = 1.0;
    }
    Eigen::MatrixXd Pn = F * P_ * F.transpose();
    const Eigen::Matrix3d cov = feet[i].encoder_covariance + nz.kinematics * Eigen::Matrix3d::Identity();
    const Eigen::Matrix3d R_new = params_.pre_correction_rotation_for_new_contacts ? R_pre : x_.R;
    Pn.block<3, 3>(ins, ins) += R_new * cov * R_new.transpose() +
                                params_.new_contact_position * Eigen::Matrix3d::Identity();
    P_ = Pn;
    order_.push_back(i);
    d_.push_back(x_.p + R_new * feet[i].position);
  }
}

}  // namespace leg_odometry
