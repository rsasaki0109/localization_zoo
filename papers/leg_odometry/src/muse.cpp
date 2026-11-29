#include "leg_odometry/muse.h"

#include <Eigen/SVD>

#include "leg_odometry/lie.h"

namespace leg_odometry {

namespace {

// Closest rotation (Frobenius norm) to a 3x3 matrix.
Eigen::Matrix3d projectToSO3(const Eigen::Matrix3d& M) {
  Eigen::JacobiSVD<Eigen::Matrix3d> svd(M, Eigen::ComputeFullU | Eigen::ComputeFullV);
  Eigen::Matrix3d D = Eigen::Matrix3d::Identity();
  D(2, 2) = (svd.matrixU() * svd.matrixV().transpose()).determinant() < 0.0 ? -1.0 : 1.0;
  return svd.matrixU() * D * svd.matrixV().transpose();
}

Eigen::Vector3d vex(const Eigen::Matrix3d& S) { return Eigen::Vector3d(S(2, 1), S(0, 2), S(1, 0)); }

}  // namespace

Muse::Muse(int num_feet, const MuseParams& params) : n_(num_feet), params_(params) {
  P_att_ = Eigen::Matrix<double, 6, 6>::Identity() * params_.xkf_p0;
  P_fus_.setZero();
  P_fus_.diagonal() << params_.fusion_p0_pos, params_.fusion_p0_vel;
}

void Muse::initialize(const NavState& state) {
  state_ = NavState();
  state_.R = state.R;
  state_.v = state.v;
  state_.p = state.p;
  R_bar_ = state.R;
  b_bar_.setZero();
  P_att_ = Eigen::Matrix<double, 6, 6>::Identity() * params_.xkf_p0;
  P_fus_.setZero();
  P_fus_.diagonal() << params_.fusion_p0_pos, params_.fusion_p0_vel;
}

int Muse::legOdometryVelocity(const std::vector<FootMeasurement>& feet, const Eigen::Vector3d& gyro,
                              Eigen::Vector3d* v) {
  // Eq. 3: a stance foot is fixed in the world, so the IMU moves at
  // -(d/dt r) - w x r relative to it, with d/dt r = J q_dot in IMU axes.
  // Eq. 4: equal-weight mean over the n_s legs in stance.
  Eigen::Vector3d sum = Eigen::Vector3d::Zero();
  int n = 0;
  for (const FootMeasurement& f : feet) {
    if (!f.contact) continue;
    sum += -(f.velocity + gyro.cross(f.position));
    ++n;
  }
  *v = n > 0 ? Eigen::Vector3d(sum / n) : Eigen::Vector3d::Zero();
  return n;
}

void Muse::attitudeStep(const Eigen::Vector3d& gyro, const Eigen::Vector3d& acc, double dt) {
  const Eigen::Vector3d up(0.0, 0.0, 1.0);  // f_n / |f_n|
  const Eigen::Vector3d mn = Eigen::Vector3d::Ones().normalized();
  const double fn = acc.norm();
  const Eigen::Vector3d a = fn > 0.0 ? Eigen::Vector3d(acc / fn) : up;
  const bool mag = params_.use_pseudo_magnetometer;
  const Eigen::Vector3d mb = state_.R.transpose() * mn;  // R_hat of the previous step

  // --- NLO (Grip et al. 2015 form):
  //   R_bar' = R_bar [w - b_bar]x + kp J,  J = sum_i (v_i^n - R_bar v_i^b) v_i^b^T
  //   b_bar' = -kp ki vex(Pa(R_bar^T J))
  // with the vector pairs v1 = f, v2 = f x m, v3 = f x (f x m) (normalised),
  // only v1 without the pseudo-magnetometer.
  Eigen::Matrix3d J = (up - R_bar_ * a) * a.transpose();
  if (mag) {
    const Eigen::Vector3d v2b = a.cross(mb).normalized(), v3b = a.cross(a.cross(mb)).normalized();
    const Eigen::Vector3d v2n = up.cross(mn).normalized(), v3n = up.cross(up.cross(mn)).normalized();
    J += (v2n - R_bar_ * v2b) * v2b.transpose() + (v3n - R_bar_ * v3b) * v3b.transpose();
  }
  const Eigen::Matrix3d RtJ = R_bar_.transpose() * J;
  const Eigen::Vector3d b_dot = -params_.nlo_kp * params_.nlo_ki * vex(0.5 * (RtJ - RtJ.transpose()));
  const Eigen::Vector3d w_bar = gyro - b_bar_;
  R_bar_ = projectToSO3(R_bar_ * expSO3(w_bar * dt) + dt * params_.nlo_kp * J);
  b_bar_ += dt * b_dot;

  // --- XKF (eq. 6), error e = [Log(R_bar^T R_hat); b_hat - b_bar], F, H at
  // xbar.  The mean of x_hat is propagated with the model (exact on the
  // group for this kinematics), the covariance with F(xbar).
  NavState& s = state_;
  s.R = s.R * expSO3((gyro - s.gyro_bias) * dt);
  Eigen::Matrix<double, 6, 6> Phi = Eigen::Matrix<double, 6, 6>::Identity();
  Phi.block<3, 3>(0, 0) = expSO3(-w_bar * dt);
  Phi.block<3, 3>(0, 3) = -Eigen::Matrix3d::Identity() * dt;
  const double q = params_.xkf_q * dt * dt;  // Gamma Q Gamma^T, Gamma = G dt
  P_att_ = Phi * P_att_ * Phi.transpose();
  P_att_.diagonal().array() += q;

  // Measurement z = [f_b/|f_b|; m_b] = [R^T up; R^T m_n]; with
  // R = R_bar Exp(d), h ~ h(xbar) + [h(xbar)]x d.
  const int m = mag ? 6 : 3;
  Eigen::VectorXd z(m), hb(m), rdiag(m);
  Eigen::MatrixXd H = Eigen::MatrixXd::Zero(m, 6);
  z.head<3>() = a;
  hb.head<3>() = R_bar_.transpose() * up;
  rdiag.head<3>().setConstant(params_.xkf_r_acc);
  if (mag) {
    z.tail<3>() = mb;
    hb.tail<3>() = R_bar_.transpose() * mn;
    rdiag.tail<3>().setConstant(params_.xkf_r_mag);
  }
  for (int r = 0; r < m; r += 3) H.block<3, 3>(r, 0) = skew(hb.segment<3>(r));
  Eigen::Matrix<double, 6, 1> e;
  e << logSO3(R_bar_.transpose() * s.R), s.gyro_bias - b_bar_;
  const Eigen::VectorXd y = z - hb - H * e;  // eq. 6a innovation
  const Eigen::MatrixXd Sm = H * P_att_ * H.transpose() + Eigen::MatrixXd(rdiag.asDiagonal());
  // Eq. 6c is printed as P H^T P^-1; the standard gain is used.
  const Eigen::MatrixXd K = P_att_ * H.transpose() * Sm.inverse();
  e += K * y;
  P_att_ = (Eigen::Matrix<double, 6, 6>::Identity() - K * H) * P_att_;
  P_att_ = 0.5 * (P_att_ + P_att_.transpose()).eval();
  s.R = R_bar_ * expSO3(e.head<3>());
  s.gyro_bias = b_bar_ + e.tail<3>();
}

void Muse::fusionStep(const Eigen::Vector3d& acc, double dt, const std::vector<FootMeasurement>& feet,
                      const Eigen::Vector3d& gyro_now) {
  NavState& s = state_;
  // Eq. 9: p' = v, v' = u = R f - g.
  const Eigen::Vector3d u = s.R * acc - Eigen::Vector3d(0.0, 0.0, params_.gravity);
  s.p += s.v * dt + 0.5 * u * dt * dt;
  s.v += u * dt;
  Eigen::Matrix<double, 6, 6> Phi = Eigen::Matrix<double, 6, 6>::Identity();
  Phi.block<3, 3>(0, 3) = Eigen::Matrix3d::Identity() * dt;
  P_fus_ = Phi * P_fus_ * Phi.transpose();
  P_fus_.diagonal().head<3>() += params_.fusion_q_pos * dt * dt;
  P_fus_.diagonal().tail<3>() += params_.fusion_q_vel * dt * dt;

  stance_ = legOdometryVelocity(feet, gyro_now, &leg_velocity_);
  if (stance_ == 0 && !params_.zero_stance_update) return;
  // Eq. 10 restricted to the leg-odometry rows: z = R v_b, H = [0 I].
  const Eigen::Vector3d z = s.R * leg_velocity_;
  const Eigen::Matrix3d S = P_fus_.block<3, 3>(3, 3) + Eigen::Matrix3d(params_.fusion_r_vel.asDiagonal());
  const Eigen::Matrix<double, 6, 3> K = P_fus_.block<6, 3>(0, 3) * S.inverse();
  Eigen::Matrix<double, 6, 1> dx = K * (z - s.v);
  s.p += dx.head<3>();
  s.v += dx.tail<3>();
  Eigen::Matrix<double, 3, 6> H = Eigen::Matrix<double, 3, 6>::Zero();
  H.block<3, 3>(0, 3).setIdentity();
  P_fus_ = (Eigen::Matrix<double, 6, 6>::Identity() - K * H) * P_fus_;
  P_fus_ = 0.5 * (P_fus_ + P_fus_.transpose()).eval();
}

void Muse::step(const Eigen::Vector3d& gyro, const Eigen::Vector3d& acc, double dt,
                const std::vector<FootMeasurement>& feet, const Eigen::Vector3d& gyro_now) {
  if (dt <= 0.0) return;
  attitudeStep(gyro, acc, dt);
  fusionStep(acc, dt, feet, gyro_now);
}

}  // namespace leg_odometry
