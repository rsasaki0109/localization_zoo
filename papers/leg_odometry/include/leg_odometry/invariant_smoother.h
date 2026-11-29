// Z. Yoon, J.-H. Kim, H.-W. Park, "Invariant Smoother for Legged Robot State
// Estimation With Dynamic Contact Event Information", IEEE T-RO 40,
// pp. 193-212, 2024 (open access, CC BY 4.0).
//
// Written from the paper; the authors' code was not used.  Fixed-lag
// right-invariant smoother:
// - state X_i in SE_{2+N}(3) with all N feet, plus IMU biases (eq. 39),
//   error e_i = [xi_i; zeta_i] in R^{15+3N} with X = Exp(xi) Xbar (eq. 46);
// - prior cost (eq. 54), propagation cost (eqs. 60-64), observation cost
//   (eq. 70), marginalised prior (eqs. 71-72);
// - Gauss-Newton with Armijo backtracking (eqs. 35-38, Sec. VII);
// - slip rejection by foot-velocity re-evaluation (Sec. V-A) and the
//   contact loop cost (Sec. V-B, eq. 73), both switchable.
#pragma once

#include <Eigen/Dense>
#include <deque>
#include <vector>

#include "leg_odometry/types.h"

namespace leg_odometry {

struct InvariantSmootherParams {
  LegOdometryNoise noise;  // foot_contact is Sigma^c; foot_swing see below
  LegOdometryPrior prior;
  double gravity = 9.81;
  bool estimate_biases = true;

  // Number of propagation intervals kept in the window (the benchmark's
  // "WS"; the window holds window_size + 1 states).
  int window_size = 3;
  // Gauss-Newton (Sec. VII): iterate until |dcost| / cost <= tolerance, at
  // most max_iterations; backtracking alpha <- gamma alpha up to
  // max_backtracking times.
  int max_iterations = 10;
  double cost_tolerance = 1e-3;
  int max_backtracking = 3;
  double backtracking_rate = 0.3;

  // Sec. V-A slip rejection: a foot in contact whose estimated velocity
  // exceeds slip_velocity_threshold uses the slip covariance in the
  // propagation cost.  foot_slip is a density like foot_contact.
  bool slip_rejection = false;
  double slip_velocity_threshold = 0.3;  // alpha_v [m/s], Table II
  double foot_slip = 1e-1;               // Sigma^s density [(m/s)^2 s]
  // Sec. V-B contact loop: d_a = d_b between the ends of a span in which a
  // foot stays in contact with velocity below alpha_v and acceleration
  // below alpha_a.  Covariance Sigma^cl * (t_b - t_a) (eq. 73).
  bool contact_loop = false;
  double loop_acceleration_threshold = 40.0;  // alpha_a [m/s^2], Table II
  double contact_loop_variance = 1e-4;        // sigma_cl^2 [(m/s)^2], Table II 0.01 m/s

  // Not in the paper: the propagation noise of a foot that is not in
  // contact.  The paper keeps all N feet in the state (e in R^{15+3N}) but
  // only discusses feet in contact; a swing foot is let move freely.
  double foot_swing = 1.0;  // [(m/s)^2 s]
  // Not in the paper: a measurement closer than this to the newest state
  // (duplicated time stamps; 15 rows of CYN-1, 3 of ARC-3) adds no state:
  // its interval is carried to the next measurement.  A near-zero interval
  // gives a near-singular propagation covariance that breaks the Gauss-Newton
  // step of the window.
  double min_state_interval = 1e-3;  // [s]
};

class InvariantSmoother {
 public:
  InvariantSmoother(int num_feet, const InvariantSmootherParams& params);

  void initialize(const NavState& state, const std::vector<FootMeasurement>& feet, double t = 0.0);
  bool initialized() const { return !nodes_.empty(); }

  // Adds a state propagated with the IMU sample held over dt from the newest
  // state (eq. 60), with the kinematics measured at the new time, then
  // re-optimises the window and marginalises the oldest state when the
  // window is full.
  void addMeasurement(const Eigen::Vector3d& gyro, const Eigen::Vector3d& acc, double dt,
                      const std::vector<FootMeasurement>& feet);

  // Newest state of the window.
  const NavState& state() const { return nodes_.back().nav; }
  const std::vector<Eigen::Vector3d>& feet() const { return nodes_.back().d; }
  int dim() const { return 15 + 3 * n_; }
  int windowStates() const { return static_cast<int>(nodes_.size()); }
  int lastIterations() const { return last_iterations_; }
  // Number of contact loop factors in the last optimisation.
  int lastLoopFactors() const { return last_loops_; }
  // Number of (interval, foot) pairs given the slip covariance (Sec. V-A) in
  // the last optimisation.
  int lastSlipFactors() const { return last_slips_; }

  // Error-state indices of one state.
  static constexpr int kPhi = 0, kV = 3, kP = 6, kD = 9;
  int idxD(int i) const { return kD + 3 * i; }
  int idxBg() const { return kD + 3 * n_; }
  int idxBa() const { return kD + 3 * n_ + 3; }

 private:
  struct Node {
    double t = 0.0;
    NavState nav;
    std::vector<Eigen::Vector3d> d;      // world foot positions
    std::vector<FootMeasurement> feet;   // kinematics at this time
    // IMU sample that propagates this node to the next one, and its dt.
    Eigen::Vector3d gyro = Eigen::Vector3d::Zero(), acc = Eigen::Vector3d::Zero();
    double dt = 0.0;
  };
  // Prior on the oldest node in square-root form (eqs. 71-72):
  // cost |r + J (D + e)|^2 with D = [Log(X Xlin^-1); x - xlin].  The initial
  // prior (eq. 54) is J = P0^-1/2 on R, v, p and the biases, r = 0.  After
  // marginalisation J and r come from the eigen-decomposition of the Schur
  // complement, keeping only positive eigenvalues, so the cost stays a sum
  // of squares.
  struct Prior {
    Node lin;
    Eigen::MatrixXd J;
    Eigen::VectorXd r;
  };

  // Factor structure of one optimisation: per propagation interval and
  // foot, the noise density of d (contact, slip or swing); and the contact
  // loops (foot, a, b).  Fixed while Gauss-Newton runs and re-evaluated
  // from the current estimates at every new measurement (Sec. V-A).
  struct Structure {
    std::vector<std::vector<double>> density;
    struct Loop {
      int foot, a, b;
    };
    std::vector<Loop> loops;
  };

  Node propagate(const Node& from) const;
  Eigen::VectorXd boxminus(const Node& a, const Node& b) const;  // [Log(Xa Xb^-1); xa - xb]
  void retract(Node* node, const Eigen::VectorXd& e) const;     // X <- Exp(xi) X, x <- x + zeta
  Eigen::MatrixXd propagationJacobian(const Node& n) const;      // I + A dt (eq. 64)
  Eigen::MatrixXd propagationCovariance(const Node& n, const std::vector<double>& foot_density) const;
  Eigen::Vector3d footVelocity(const std::deque<Node>& nodes, int i, int foot) const;
  Structure evaluateStructure(const std::deque<Node>& nodes) const;
  // Sum of squared Mahalanobis residuals; with H and g also the normal
  // equations H e = -g of the linearisation.
  double evaluate(const std::deque<Node>& nodes, const Structure& st, Eigen::MatrixXd* H,
                  Eigen::VectorXd* g) const;
  void optimize();
  void marginalizeOldest();

  int n_;
  InvariantSmootherParams params_;
  std::deque<Node> nodes_;
  Prior prior_;
  double pending_dt_ = 0.0;
  int last_iterations_ = 0;
  int last_loops_ = 0;
  int last_slips_ = 0;
};

}  // namespace leg_odometry
