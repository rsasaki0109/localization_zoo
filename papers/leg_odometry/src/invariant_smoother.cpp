#include "leg_odometry/invariant_smoother.h"

#include <cmath>
#include <stdexcept>

#include "leg_odometry/lie.h"

namespace leg_odometry {

namespace {

Eigen::Matrix3d leftJacobianInverseSO3(const Eigen::Vector3d& w) {
  const double th = w.norm();
  const Eigen::Matrix3d W = skew(w);
  if (th < 1e-6) return Eigen::Matrix3d::Identity() - 0.5 * W + W * W / 12.0;
  const double half = 0.5 * th;
  const double cot = std::cos(half) / std::sin(half);
  return Eigen::Matrix3d::Identity() - 0.5 * W + (1.0 / (th * th) - half * cot / (th * th)) * W * W;
}

// Variance given to switched-off terms (bias estimation off) so that the
// covariances stay invertible.  Only used where the variance is zero: a
// global floor would swamp the 1e-16-scale bias random walk per step.
constexpr double kFloor = 1e-14;

// Symmetric positive definite solves with Jacobi scaling: the information
// of the bias random walk is ~1e15 while that of a swing foot is ~1, so the
// unscaled matrices are too badly conditioned for a plain factorisation.
Eigen::MatrixXd spdSolve(const Eigen::MatrixXd& A, const Eigen::MatrixXd& B) {
  const Eigen::VectorXd s = A.diagonal().cwiseAbs().cwiseMax(1e-300).cwiseSqrt().cwiseInverse();
  const Eigen::MatrixXd As = s.asDiagonal() * A * s.asDiagonal();
  return s.asDiagonal() * As.ldlt().solve(s.asDiagonal() * B);
}

Eigen::MatrixXd spdInverse(const Eigen::MatrixXd& A) {
  return spdSolve(A, Eigen::MatrixXd::Identity(A.rows(), A.cols()));
}

}  // namespace

InvariantSmoother::InvariantSmoother(int num_feet, const InvariantSmootherParams& params)
    : n_(num_feet), params_(params) {
  if (num_feet < 1) throw std::invalid_argument("InvariantSmoother: need at least one foot");
  if (params.window_size < 1) throw std::invalid_argument("InvariantSmoother: window_size must be >= 1");
}

void InvariantSmoother::initialize(const NavState& state, const std::vector<FootMeasurement>& feet, double t) {
  if (static_cast<int>(feet.size()) != n_) throw std::invalid_argument("InvariantSmoother: wrong foot count");
  Node n;
  n.t = t;
  n.nav = state;
  if (!params_.estimate_biases) {
    n.nav.gyro_bias.setZero();
    n.nav.acc_bias.setZero();
  }
  n.feet = feet;
  n.d.resize(n_);
  // d_0 is set by the kinematics, not by the prior (Sec. IV-B 1).
  for (int i = 0; i < n_; ++i) n.d[i] = n.nav.p + n.nav.R * feet[i].position;
  nodes_.clear();
  nodes_.push_back(n);
  pending_dt_ = 0.0;

  // eq. (54): prior on R, v, p and the biases, none on the feet.
  const int D = dim();
  const LegOdometryPrior& pr = params_.prior;
  prior_.lin = n;
  prior_.r = Eigen::VectorXd::Zero(15);
  prior_.J = Eigen::MatrixXd::Zero(15, D);
  for (int k = 0; k < 3; ++k) {
    prior_.J(k, kPhi + k) = 1.0 / std::sqrt(pr.orientation);
    prior_.J(3 + k, kV + k) = 1.0 / std::sqrt(pr.velocity);
    prior_.J(6 + k, kP + k) = 1.0 / std::sqrt(pr.position);
    prior_.J(9 + k, idxBg() + k) = 1.0 / std::sqrt(std::max(params_.estimate_biases ? pr.gyro_bias : 0.0, kFloor));
    prior_.J(12 + k, idxBa() + k) = 1.0 / std::sqrt(std::max(params_.estimate_biases ? pr.acc_bias : 0.0, kFloor));
  }
  last_iterations_ = 0;
  last_loops_ = 0;
}

InvariantSmoother::Node InvariantSmoother::propagate(const Node& from) const {
  // eq. (60)
  const Eigen::Vector3d g(0.0, 0.0, -params_.gravity);
  const double dt = from.dt;
  const Eigen::Vector3d w = from.gyro - from.nav.gyro_bias;
  const Eigen::Vector3d a = from.acc - from.nav.acc_bias;
  const Eigen::Matrix3d& R = from.nav.R;
  Node n;
  n.t = from.t + dt;
  n.nav = from.nav;
  n.nav.R = R * expSO3(w * dt);
  n.nav.v = from.nav.v + R * a * dt + g * dt;
  n.nav.p = from.nav.p + from.nav.v * dt + 0.5 * R * a * dt * dt + 0.5 * g * dt * dt;
  n.d = from.d;
  return n;
}

Eigen::VectorXd InvariantSmoother::boxminus(const Node& a, const Node& b) const {
  Eigen::VectorXd e(dim());
  const Eigen::Matrix3d R = a.nav.R * b.nav.R.transpose();
  const Eigen::Vector3d phi = logSO3(R);
  const Eigen::Matrix3d Jinv = leftJacobianInverseSO3(phi);
  e.segment<3>(kPhi) = phi;
  e.segment<3>(kV) = Jinv * (a.nav.v - R * b.nav.v);
  e.segment<3>(kP) = Jinv * (a.nav.p - R * b.nav.p);
  for (int i = 0; i < n_; ++i) e.segment<3>(idxD(i)) = Jinv * (a.d[i] - R * b.d[i]);
  e.segment<3>(idxBg()) = a.nav.gyro_bias - b.nav.gyro_bias;
  e.segment<3>(idxBa()) = a.nav.acc_bias - b.nav.acc_bias;
  return e;
}

void InvariantSmoother::retract(Node* n, const Eigen::VectorXd& e) const {
  // eq. (46): X <- Exp(xi) X with the SE_K(3) exponential of eq. (12).
  const Eigen::Vector3d phi = e.segment<3>(kPhi);
  const Eigen::Matrix3d G0 = expSO3(phi), J = leftJacobianSO3(phi);
  n->nav.R = G0 * n->nav.R;
  n->nav.v = G0 * n->nav.v + J * e.segment<3>(kV);
  n->nav.p = G0 * n->nav.p + J * e.segment<3>(kP);
  for (int i = 0; i < n_; ++i) n->d[i] = G0 * n->d[i] + J * e.segment<3>(idxD(i));
  if (params_.estimate_biases) {
    n->nav.gyro_bias += e.segment<3>(idxBg());
    n->nav.acc_bias += e.segment<3>(idxBa());
  }
}

Eigen::MatrixXd InvariantSmoother::propagationJacobian(const Node& n) const {
  // I + A_i dt with A of eq. (59), evaluated at the operating point.
  const int D = dim();
  const Eigen::Vector3d g(0.0, 0.0, -params_.gravity);
  const Eigen::Matrix3d& R = n.nav.R;
  Eigen::MatrixXd A = Eigen::MatrixXd::Zero(D, D);
  A.block<3, 3>(kV, kPhi) = skew(g);
  A.block<3, 3>(kP, kV) = Eigen::Matrix3d::Identity();
  if (params_.estimate_biases) {
    A.block<3, 3>(kPhi, idxBg()) = -R;
    A.block<3, 3>(kV, idxBg()) = -skew(n.nav.v) * R;
    A.block<3, 3>(kV, idxBa()) = -R;
    A.block<3, 3>(kP, idxBg()) = -skew(n.nav.p) * R;
    for (int i = 0; i < n_; ++i) A.block<3, 3>(idxD(i), idxBg()) = -skew(n.d[i]) * R;
  }
  return Eigen::MatrixXd::Identity(D, D) + A * n.dt;
}

Eigen::MatrixXd InvariantSmoother::propagationCovariance(const Node& n, const std::vector<double>& foot_density) const {
  // eq. (64): A_Prop Cov(w) A_Prop^T with A_Prop = blkdiag(Ad_X, I6) dt and
  // the accelerometer noise also on the position (w^a dt).  With
  // continuous densities Q this is blkdiag(Ad, I) Q blkdiag(Ad, I)^T dt.
  const int D = dim();
  const LegOdometryNoise& nz = params_.noise;
  const double dt = n.dt;
  Eigen::VectorXd q(D);
  q.segment<3>(kPhi).setConstant(nz.gyro);
  q.segment<3>(kV).setConstant(nz.acc);
  q.segment<3>(kP).setConstant(nz.acc * dt * dt);
  for (int i = 0; i < n_; ++i) q.segment<3>(idxD(i)).setConstant(foot_density[i]);
  q.segment<3>(idxBg()).setConstant(params_.estimate_biases ? nz.gyro_bias : 0.0);
  q.segment<3>(idxBa()).setConstant(params_.estimate_biases ? nz.acc_bias : 0.0);
  for (int k = 0; k < D; ++k)
    if (!(q[k] > 0.0)) q[k] = kFloor / std::max(dt, 1e-9);
  const Eigen::Matrix3d& R = n.nav.R;
  Eigen::MatrixXd Adj = Eigen::MatrixXd::Identity(D, D);
  Adj.block<3, 3>(kPhi, kPhi) = R;
  Adj.block<3, 3>(kV, kPhi) = skew(n.nav.v) * R;
  Adj.block<3, 3>(kV, kV) = R;
  Adj.block<3, 3>(kP, kPhi) = skew(n.nav.p) * R;
  Adj.block<3, 3>(kP, kP) = R;
  for (int i = 0; i < n_; ++i) {
    Adj.block<3, 3>(idxD(i), kPhi) = skew(n.d[i]) * R;
    Adj.block<3, 3>(idxD(i), idxD(i)) = R;
  }
  return Adj * q.asDiagonal() * Adj.transpose() * dt;
}

Eigen::Vector3d InvariantSmoother::footVelocity(const std::deque<Node>& nodes, int i, int foot) const {
  // Sec. V-A: v_foot = v + R J(q) qdot + R (w - b_w)^x fk(q).
  const Node& n = nodes[i];
  const Eigen::Vector3d gyro = (n.dt > 0.0 || i == 0) ? n.gyro : nodes[i - 1].gyro;
  const Eigen::Vector3d w = gyro - n.nav.gyro_bias;
  const FootMeasurement& f = n.feet[foot];
  return n.nav.v + n.nav.R * (f.velocity + w.cross(f.position));
}

InvariantSmoother::Structure InvariantSmoother::evaluateStructure(const std::deque<Node>& nodes) const {
  const int S = static_cast<int>(nodes.size());
  Structure st;
  std::vector<std::vector<Eigen::Vector3d>> vf(S, std::vector<Eigen::Vector3d>(n_));
  for (int i = 0; i < S; ++i)
    for (int k = 0; k < n_; ++k) vf[i][k] = footVelocity(nodes, i, k);
  const LegOdometryNoise& nz = params_.noise;
  st.density.assign(S > 0 ? S - 1 : 0, std::vector<double>(n_, nz.foot_contact));
  for (int i = 0; i + 1 < S; ++i) {
    for (int k = 0; k < n_; ++k) {
      const bool contact = nodes[i].feet[k].contact && nodes[i + 1].feet[k].contact;
      if (!contact) {
        st.density[i][k] = params_.foot_swing;
      } else if (params_.slip_rejection &&
                 (vf[i][k].norm() > params_.slip_velocity_threshold ||
                  vf[i + 1][k].norm() > params_.slip_velocity_threshold)) {
        st.density[i][k] = params_.foot_slip;
      }
    }
  }
  if (params_.contact_loop) {
    // Maximal runs of states in static contact: foot in contact, velocity
    // below alpha_v and (from the second state on) acceleration below
    // alpha_a; a loop joins the two ends of each run of >= 2 states.
    for (int k = 0; k < n_; ++k) {
      int start = -1;
      for (int i = 0; i <= S; ++i) {
        bool ok = false;
        if (i < S) {
          ok = nodes[i].feet[k].contact && vf[i][k].norm() <= params_.slip_velocity_threshold;
          if (ok && start >= 0 && i > start) {
            const double dt = nodes[i - 1].dt;
            ok = dt > 0.0 && (vf[i][k] - vf[i - 1][k]).norm() / dt <= params_.loop_acceleration_threshold;
          }
        }
        if (ok && start < 0) start = i;
        if (!ok) {
          if (start >= 0 && i - 1 > start) st.loops.push_back({k, start, i - 1});
          start = (i < S && nodes[i].feet[k].contact && vf[i][k].norm() <= params_.slip_velocity_threshold) ? i : -1;
        }
      }
    }
  }
  return st;
}

double InvariantSmoother::evaluate(const std::deque<Node>& nodes, const Structure& st, Eigen::MatrixXd* H,
                                   Eigen::VectorXd* g) const {
  const int D = dim();
  const int S = static_cast<int>(nodes.size());
  const bool lin = H != nullptr;
  if (lin) {
    H->setZero(S * D, S * D);
    g->setZero(S * D);
  }
  double cost = 0.0;

  // Prior / marginalised prior on the oldest state (eqs. 54, 72): J = I.
  {
    const Eigen::VectorXd rho = prior_.r + prior_.J * boxminus(nodes[0], prior_.lin);
    cost += rho.squaredNorm();
    if (lin) {
      H->block(0, 0, D, D) += prior_.J.transpose() * prior_.J;
      g->segment(0, D) += prior_.J.transpose() * rho;
    }
  }
  // Propagation (eq. 64): r = Log(X_{i+1} f(X_i)^-1) linearised as
  // rbar + e_{i+1} - (I + A dt) e_i.
  for (int i = 0; i + 1 < S; ++i) {
    const Node pred = propagate(nodes[i]);
    const Eigen::VectorXd r = boxminus(nodes[i + 1], pred);
    Eigen::MatrixXd W = spdInverse(propagationCovariance(nodes[i], st.density[i]));
    W = 0.5 * (W + W.transpose());
    const Eigen::VectorXd Wr = W * r;
    cost += r.dot(Wr);
    if (lin) {
      const Eigen::MatrixXd Phi = propagationJacobian(nodes[i]);
      const Eigen::MatrixXd WPhi = W * Phi;
      H->block(i * D, i * D, D, D) += Phi.transpose() * WPhi;
      H->block((i + 1) * D, (i + 1) * D, D, D) += W;
      H->block(i * D, (i + 1) * D, D, D) -= WPhi.transpose();
      H->block((i + 1) * D, i * D, D, D) -= WPhi;
      g->segment(i * D, D) -= Phi.transpose() * Wr;
      g->segment((i + 1) * D, D) += Wr;
    }
  }
  // Observation (eq. 70): r = R s + p - d, J = [+I on p, -I on d]; it does
  // not depend on the state (group-affine).
  for (int i = 0; i < S; ++i) {
    const Node& n = nodes[i];
    for (int k = 0; k < n_; ++k) {
      const FootMeasurement& f = n.feet[k];
      const Eigen::Vector3d r = n.nav.R * f.position + n.nav.p - n.d[k];
      Eigen::Matrix3d C = f.encoder_covariance + params_.noise.kinematics * Eigen::Matrix3d::Identity();
      C = n.nav.R * C * n.nav.R.transpose();
      C.diagonal().array() += kFloor;
      const Eigen::Matrix3d W = C.inverse();
      const Eigen::Vector3d Wr = W * r;
      cost += r.dot(Wr);
      if (lin) {
        const int p = i * D + kP, d = i * D + idxD(k);
        H->block<3, 3>(p, p) += W;
        H->block<3, 3>(d, d) += W;
        H->block<3, 3>(p, d) -= W;
        H->block<3, 3>(d, p) -= W;
        g->segment<3>(p) += Wr;
        g->segment<3>(d) -= Wr;
      }
    }
  }
  // Contact loop (eq. 73): r = d_a - d_b, d = R_E dbar + xi_d.
  for (const auto& lp : st.loops) {
    const Node& na = nodes[lp.a];
    const Node& nb = nodes[lp.b];
    const Eigen::Vector3d r = na.d[lp.foot] - nb.d[lp.foot];
    const double span = std::max(nb.t - na.t, 1e-6);
    const double w = 1.0 / (params_.contact_loop_variance * span);
    cost += w * r.squaredNorm();
    if (lin) {
      Eigen::MatrixXd J = Eigen::MatrixXd::Zero(3, S * D);
      J.block<3, 3>(0, lp.a * D + kPhi) = -skew(na.d[lp.foot]);
      J.block<3, 3>(0, lp.a * D + idxD(lp.foot)) = Eigen::Matrix3d::Identity();
      J.block<3, 3>(0, lp.b * D + kPhi) = skew(nb.d[lp.foot]);
      J.block<3, 3>(0, lp.b * D + idxD(lp.foot)) = -Eigen::Matrix3d::Identity();
      *H += w * J.transpose() * J;
      *g += w * J.transpose() * r;
    }
  }
  return cost;
}

void InvariantSmoother::optimize() {
  const Structure st = evaluateStructure(nodes_);
  last_loops_ = static_cast<int>(st.loops.size());
  last_slips_ = 0;
  if (params_.slip_rejection)
    for (size_t i = 0; i < st.density.size(); ++i)
      for (int k = 0; k < n_; ++k)
        if (st.density[i][k] == params_.foot_slip && nodes_[i].feet[k].contact && nodes_[i + 1].feet[k].contact) ++last_slips_;
  const int D = dim();
  const int S = static_cast<int>(nodes_.size());
  Eigen::MatrixXd H;
  Eigen::VectorXd g;
  double cost = evaluate(nodes_, st, &H, &g);
  last_iterations_ = 0;
  for (int it = 0; it < params_.max_iterations; ++it) {
    ++last_iterations_;
    const Eigen::VectorXd delta = -spdSolve(H, g);  // eq. (35)
    double alpha = 1.0;
    std::deque<Node> trial;
    double trial_cost = 0.0;
    for (int b = 0;; ++b) {
      trial = nodes_;
      for (int i = 0; i < S; ++i) retract(&trial[i], alpha * delta.segment(i * D, D));  // eqs. (37)-(38)
      trial_cost = evaluate(trial, st, nullptr, nullptr);
      if (trial_cost <= cost || b >= params_.max_backtracking) break;
      alpha *= params_.backtracking_rate;
    }
    // Not stated in the paper: when backtracking finds no step that lowers
    // the cost, keep the current estimate and stop.
    if (!(trial_cost <= cost)) break;
    nodes_ = trial;
    const double change = std::abs(cost - trial_cost) / std::max(cost, 1e-300);
    if (change <= params_.cost_tolerance || it + 1 == params_.max_iterations) break;
    cost = evaluate(nodes_, st, &H, &g);
  }
}

void InvariantSmoother::marginalizeOldest() {
  // eqs. (71)-(72): Schur complement of the factors that touch the oldest
  // state (its prior, its propagation factor and its observations), onto
  // the next state.  Contact loops that reach the oldest state are dropped.
  std::deque<Node> two(nodes_.begin(), nodes_.begin() + 2);
  Structure st = evaluateStructure(nodes_);
  st.density.resize(1);
  st.loops.clear();
  // evaluate() also adds the observations of the second state, which stay
  // in the window: subtract them again below.
  const int D = dim();
  Eigen::MatrixXd H;
  Eigen::VectorXd g;
  evaluate(two, st, &H, &g);
  std::deque<Node> second(nodes_.begin() + 1, nodes_.begin() + 2);
  {
    // Observation terms of the second state alone (same formulas).
    for (int k = 0; k < n_; ++k) {
      const Node& n = second[0];
      const FootMeasurement& f = n.feet[k];
      const Eigen::Vector3d r = n.nav.R * f.position + n.nav.p - n.d[k];
      Eigen::Matrix3d C = f.encoder_covariance + params_.noise.kinematics * Eigen::Matrix3d::Identity();
      C = n.nav.R * C * n.nav.R.transpose();
      C.diagonal().array() += kFloor;
      const Eigen::Matrix3d W = C.inverse();
      const Eigen::Vector3d Wr = W * r;
      const int p = D + kP, d = D + idxD(k);
      H.block<3, 3>(p, p) -= W;
      H.block<3, 3>(d, d) -= W;
      H.block<3, 3>(p, d) += W;
      H.block<3, 3>(d, p) += W;
      g.segment<3>(p) -= Wr;
      g.segment<3>(d) += Wr;
    }
  }
  const Eigen::MatrixXd H00 = H.block(0, 0, D, D), H01 = H.block(0, D, D, D), H11 = H.block(D, D, D, D);
  Eigen::MatrixXd B(D, D + 1);
  B << H01, g.segment(0, D);
  const Eigen::MatrixXd X = spdSolve(H00, B);
  Eigen::MatrixXd Hm = H11 - H01.transpose() * X.leftCols(D);
  Hm = 0.5 * (Hm + Hm.transpose());
  const Eigen::VectorXd gm = g.segment(D, D) - H01.transpose() * X.col(D);
  // Square-root form of the marginal: Hm = J^T J, gm = J^T r, from the
  // eigen-decomposition in Jacobi-scaled coordinates, dropping eigenvalues
  // that are not clearly positive (round-off makes the Schur complement of
  // a ~1e15-conditioned system slightly indefinite).
  const Eigen::VectorXd s = Hm.diagonal().cwiseAbs().cwiseMax(1e-300).cwiseSqrt().cwiseInverse();
  const Eigen::MatrixXd Hs = s.asDiagonal() * Hm * s.asDiagonal();
  const Eigen::SelfAdjointEigenSolver<Eigen::MatrixXd> es(0.5 * (Hs + Hs.transpose()));
  const double tol = 1e-10 * std::max(es.eigenvalues().maxCoeff(), 1e-300);
  std::vector<int> keep;
  for (int k = 0; k < D; ++k)
    if (es.eigenvalues()(k) > tol) keep.push_back(k);
  const int K = static_cast<int>(keep.size());
  Eigen::MatrixXd J(K, D);
  Eigen::VectorXd r(K);
  const Eigen::VectorXd gs = s.asDiagonal() * gm;
  for (int m = 0; m < K; ++m) {
    const double lam = es.eigenvalues()(keep[m]);
    const Eigen::VectorXd u = es.eigenvectors().col(keep[m]);
    J.row(m) = std::sqrt(lam) * (u.transpose() * s.cwiseInverse().asDiagonal());
    r(m) = u.dot(gs) / std::sqrt(lam);
  }
  prior_.lin = nodes_[1];
  prior_.J = J;
  prior_.r = r;
  nodes_.pop_front();
}

void InvariantSmoother::addMeasurement(const Eigen::Vector3d& gyro, const Eigen::Vector3d& acc, double dt,
                                       const std::vector<FootMeasurement>& feet) {
  if (nodes_.empty()) throw std::logic_error("InvariantSmoother::addMeasurement before initialize");
  if (static_cast<int>(feet.size()) != n_) throw std::invalid_argument("InvariantSmoother: wrong foot count");
  if (!(dt > 0.0)) return;
  dt += pending_dt_;
  if (dt < params_.min_state_interval) {
    pending_dt_ = dt;
    last_iterations_ = 0;
    return;
  }
  pending_dt_ = 0.0;
  Node& last = nodes_.back();
  last.gyro = gyro;
  last.acc = acc;
  last.dt = dt;
  Node n = propagate(last);
  n.feet = feet;
  // Operating point only (the costs do not change): a foot that touches
  // down starts at its kinematic position.
  for (int k = 0; k < n_; ++k)
    if (feet[k].contact && !last.feet[k].contact) n.d[k] = n.nav.p + n.nav.R * feet[k].position;
  nodes_.push_back(n);
  optimize();
  if (static_cast<int>(nodes_.size()) > params_.window_size + 1) marginalizeOldest();
}

}  // namespace leg_odometry
