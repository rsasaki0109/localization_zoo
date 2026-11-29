#include <gtest/gtest.h>

#include <cmath>

#include "leg_odometry/bloesch_ekf.h"
#include "leg_odometry/contact_inekf.h"
#include "leg_odometry/invariant_smoother.h"
#include "leg_odometry/muse.h"
#include "leg_odometry/lie.h"
#include "leg_odometry/robot_model.h"
#include "leg_odometry/urdf_kinematics.h"
#include "simulated_robot.h"

using namespace leg_odometry;

namespace {

// A 3-DoF quadruped leg (HAA about x, HFE and KFE about y) and a longer
// 6-DoF test chain with a prismatic joint, in URDF.
const char* kTestUrdf = R"(<?xml version="1.0"?>
<robot name="test">
  <link name="base"/>
  <!-- comment with a <joint name="ignored" type="fixed"> inside -->
  <joint name="imu_joint" type="fixed"><parent link="base"/><child link="imu"/>
    <origin xyz="-0.25 0.0 0.08" rpy="3.141592653589793 0 3.141592653589793"/></joint>
  <joint name="HAA" type="revolute"><parent link="base"/><child link="hip"/>
    <origin xyz="0.3 0.1 0.0" rpy="0 0 0"/><axis xyz="1 0 0"/></joint>
  <joint name="hip_fixed" type="fixed"><parent link="hip"/><child link="hip2"/>
    <origin xyz="0.05 0.08 0" rpy="0 0 0.2"/></joint>
  <joint name="HFE" type="revolute"><parent link="hip2"/><child link="thigh"/>
    <origin xyz="0 0 0" rpy="0 0 0"/><axis xyz="0 1 0"/></joint>
  <joint name="KFE" type="continuous"><parent link="thigh"/><child link="shank"/>
    <origin xyz="0 0.02 -0.3" rpy="0.1 0 0"/><axis xyz="0 1 0"/></joint>
  <joint name="foot_joint" type="fixed"><parent link="shank"/><child link="FOOT"/>
    <origin xyz="0.1 0.0 -0.35"/></joint>
  <joint name="hip_yaw" type="revolute"><parent link="base"/><child link="h1"/>
    <origin xyz="0 -0.1 -0.1"/><axis xyz="0 0 1"/></joint>
  <joint name="hip_roll" type="revolute"><parent link="h1"/><child link="h2"/><axis xyz="1 0 0"/></joint>
  <joint name="hip_pitch" type="revolute"><parent link="h2"/><child link="h3"/><axis xyz="0 1 0"/></joint>
  <joint name="slide" type="prismatic"><parent link="h3"/><child link="h4"/>
    <origin xyz="0 0 -0.4"/><axis xyz="0 0 1"/></joint>
  <joint name="ankle_pitch" type="revolute"><parent link="h4"/><child link="h5"/>
    <origin xyz="0 0 -0.4"/><axis xyz="0 1 0"/></joint>
  <joint name="ankle_roll" type="revolute"><parent link="h5"/><child link="TIP"/>
    <origin xyz="0.02 0 -0.05" rpy="0 0.05 0"/><axis xyz="1 0 0"/></joint>
</robot>)";

double yawOf(const Eigen::Matrix3d& R) { return std::atan2(R(1, 0), R(0, 0)); }

}  // namespace

TEST(UrdfKinematics, ParsesChainsAndSkipsComments) {
  const UrdfModel m = UrdfModel::fromString(kTestUrdf);
  EXPECT_EQ(m.joints().count("ignored"), 0u);
  const LegChain quad(m, "base", "FOOT");
  ASSERT_EQ(quad.dof(), 3);
  EXPECT_EQ(quad.jointNames()[0], "HAA");
  EXPECT_EQ(quad.jointNames()[2], "KFE");
  const LegChain long_chain(m, "base", "TIP");
  EXPECT_EQ(long_chain.dof(), 6);
  EXPECT_THROW(LegChain(m, "FOOT", "base"), std::runtime_error);
  // rpy (pi, 0, pi) is diag(-1, 1, -1), the ANYmal IMU mounting.
  const Eigen::Isometry3d T = m.fixedTransform("base", "imu");
  EXPECT_TRUE(T.linear().isApprox(Eigen::Vector3d(-1, 1, -1).asDiagonal().toDenseMatrix(), 1e-12));
  EXPECT_TRUE(T.translation().isApprox(Eigen::Vector3d(-0.25, 0.0, 0.08)));
}

TEST(UrdfKinematics, ZeroConfigurationIsSumOfOrigins) {
  const UrdfModel m = UrdfModel::fromString(kTestUrdf);
  const LegChain quad(m, "base", "FOOT");
  Eigen::Vector3d p;
  quad.compute(Eigen::Vector3d::Zero(), &p, nullptr);
  const Eigen::Matrix3d Rz = rotationFromRpy(0, 0, 0.2), Rx = rotationFromRpy(0.1, 0, 0);
  const Eigen::Vector3d expected =
      Eigen::Vector3d(0.35, 0.18, 0.0) + Rz * (Eigen::Vector3d(0, 0.02, -0.3) + Rx * Eigen::Vector3d(0.1, 0, -0.35));
  EXPECT_TRUE(p.isApprox(expected, 1e-12));
}

TEST(UrdfKinematics, JacobianMatchesFiniteDifferences) {
  const UrdfModel m = UrdfModel::fromString(kTestUrdf);
  for (const char* tip : {"FOOT", "TIP"}) {
    const LegChain chain(m, "base", tip);
    Eigen::VectorXd q = Eigen::VectorXd::LinSpaced(chain.dof(), -0.7, 0.9);
    Eigen::Vector3d p;
    Eigen::MatrixXd J;
    chain.compute(q, &p, &J);
    for (int i = 0; i < chain.dof(); ++i) {
      Eigen::VectorXd qp = q, qm = q;
      qp[i] += 1e-6;
      qm[i] -= 1e-6;
      Eigen::Vector3d pp, pm;
      chain.compute(qp, &pp, nullptr);
      chain.compute(qm, &pm, nullptr);
      EXPECT_LT((J.col(i) - (pp - pm) / 2e-6).norm(), 1e-8) << tip << " joint " << i;
    }
  }
}

TEST(RobotKinematics, FootIsExpressedInImuFrameWithEncoderCovariance) {
  const UrdfModel m = UrdfModel::fromString(kTestUrdf);
  RobotConfig cfg;
  cfg.imu_link = "imu";
  cfg.legs = {{"leg", "FOOT", "c"}};
  const RobotKinematics kin(m, cfg);
  const Eigen::Vector3d q(0.1, 0.6, -1.2);
  const FootMeasurement f = kin.foot(0, q, true, 1e-4);
  Eigen::Vector3d p_base;
  Eigen::MatrixXd J;
  kin.chain(0).compute(q, &p_base, &J);
  // diag(-1, 1, -1) mounting at (-0.25, 0, 0.08).
  const Eigen::Vector3d d = p_base - Eigen::Vector3d(-0.25, 0.0, 0.08);
  EXPECT_TRUE(f.position.isApprox(Eigen::Vector3d(-d.x(), d.y(), -d.z()), 1e-12));
  EXPECT_NEAR(f.encoder_covariance.trace(), 1e-4 * (J * J.transpose()).trace(), 1e-15);
}

TEST(BloeschEkf, GammaMatchesSeriesDefinition) {
  const Eigen::Vector3d w(0.8, -1.7, 2.4);
  for (double dt : {1e-6, 2.5e-3, 0.3}) {
    for (int n = 0; n <= 3; ++n) {
      // eq. (28) summed directly.
      Eigen::Matrix3d sum = Eigen::Matrix3d::Zero(), Wi = Eigen::Matrix3d::Identity();
      for (int i = 0; i < 30; ++i) {
        double c = std::pow(dt, i + n);
        for (int k = 1; k <= i + n; ++k) c /= k;
        sum += c * Wi;
        Wi = Wi * skew(w);
      }
      EXPECT_LT((gammaMatrix(n, w, dt) - sum).norm(), 1e-12 * std::max(1.0, sum.norm())) << "n=" << n << " dt=" << dt;
    }
  }
  EXPECT_TRUE(gammaMatrix(0, w, 0.3).isApprox(expSO3(w * 0.3), 1e-12));
}

// Noise-free quadruped trot: both filters must follow the true trajectory
// closely.
TEST(NoiseFreeTracking, BothFiltersTrackTruth) {
  const sim::Gait gait;
  const double dt = 0.0025;
  const auto data = sim::simulate(gait, 20.0, dt);
  NavState x0;
  x0.R = data[0].R;
  x0.v = data[0].v;
  x0.p = data[0].p;

  BloeschEkfParams bp;
  bp.estimate_biases = false;
  BloeschEkf bloesch(gait.legs, bp);
  bloesch.initialize(x0, data[0].feet);
  ContactInekfParams ip;
  ip.estimate_biases = false;
  ContactInekf inekf(gait.legs, ip);
  inekf.initialize(x0);
  inekf.update(data[0].feet);

  double max_pos[2] = {0, 0}, max_att[2] = {0, 0};
  for (size_t k = 1; k < data.size(); ++k) {
    bloesch.predict(data[k - 1].gyro, data[k - 1].acc, dt);
    bloesch.update(data[k].feet);
    inekf.predict(data[k - 1].gyro, data[k - 1].acc, dt);
    inekf.update(data[k].feet);
    const NavState* s[2] = {&bloesch.state(), &inekf.state()};
    for (int f = 0; f < 2; ++f) {
      max_pos[f] = std::max(max_pos[f], (s[f]->p - data[k].p).norm());
      max_att[f] = std::max(max_att[f], logSO3(s[f]->R.transpose() * data[k].R).norm());
    }
  }
  // About 18 m travelled with 20 s of turning: centimetre level and
  // sub-degree attitude.
  for (int f = 0; f < 2; ++f) {
    EXPECT_LT(max_pos[f], 0.05) << (f ? "inekf" : "bloesch");
    EXPECT_LT(max_att[f], 0.01) << (f ? "inekf" : "bloesch");
  }
}

TEST(ContactInekf, ContactPointsFollowStancePattern) {
  const sim::Gait gait;
  const auto data = sim::simulate(gait, 2.0, 0.0025);
  ContactInekf f(gait.legs, ContactInekfParams());
  NavState x0;
  x0.R = data[0].R;
  x0.p = data[0].p;
  x0.v = data[0].v;
  f.initialize(x0);
  for (size_t k = 0; k < data.size(); ++k) {
    if (k) f.predict(data[k - 1].gyro, data[k - 1].acc, 0.0025);
    f.update(data[k].feet);
    int in_contact = 0;
    for (const auto& foot : data[k].feet) in_contact += foot.contact;
    ASSERT_EQ(static_cast<int>(f.contacts().size()), in_contact);
    ASSERT_EQ(f.dim(), 15 + 3 * in_contact);
    for (const auto& kv : f.contacts()) {
      const Eigen::Vector3d truth = data[k].p + data[k].R * data[k].feet[kv.first].position;
      EXPECT_LT((kv.second - truth).norm(), 0.02);
    }
  }
}

// eq. (32): a new contact copies the position error, xi_d = xi_p, plus the
// kinematic noise R J Sigma J^T R^T.  Two contacts added in one step must
// not mix components.
TEST(ContactInekf, ContactAugmentationCopiesPositionErrorPerAxis) {
  ContactInekfParams p;
  p.prior.position = 0.5;
  ContactInekf f(2, p);
  NavState x0;
  x0.R = Eigen::AngleAxisd(0.4, Eigen::Vector3d::UnitZ()).toRotationMatrix();
  f.initialize(x0);
  std::vector<FootMeasurement> feet(2);
  for (int i = 0; i < 2; ++i) {
    feet[i].contact = true;
    feet[i].position = Eigen::Vector3d(0.3, 0.2 * i, -0.5);
  }
  feet[0].encoder_covariance = Eigen::Vector3d(1, 2, 3).asDiagonal();
  feet[1].encoder_covariance = Eigen::Vector3d(10, 20, 30).asDiagonal();
  const Eigen::MatrixXd P0 = f.covariance();
  f.update(feet);
  const Eigen::MatrixXd& P = f.covariance();
  ASSERT_EQ(P.rows(), 21);
  for (int i = 0; i < 2; ++i) {
    const int d = 9 + 3 * i;
    const Eigen::Matrix3d expected =
        P0.block<3, 3>(6, 6) + x0.R * feet[i].encoder_covariance * x0.R.transpose();
    EXPECT_TRUE((P.block<3, 3>(d, d).isApprox(expected, 1e-12))) << "contact " << i;
    EXPECT_TRUE((P.block<3, 3>(d, 6).isApprox(P0.block<3, 3>(6, 6), 1e-12)));
  }
  EXPECT_TRUE((P.block<3, 3>(9, 12).isApprox(P0.block<3, 3>(6, 6), 1e-12)));
  EXPECT_TRUE((P.block<6, 6>(15, 15).isApprox(P0.block<6, 6>(9, 9), 1e-12)));
}

// Hartley et al., Theorem 2 / Sec. 6.3: without noise and biases the
// right-invariant error is independent of the trajectory.  A yaw rotation
// and translation of the initial state (an unobservable direction) must be
// carried along unchanged.
TEST(ContactInekf, UnobservableInitialErrorIsPreservedExactly) {
  const sim::Gait gait;
  const double dt = 0.0025;
  const auto data = sim::simulate(gait, 10.0, dt);
  const Eigen::Matrix3d dR = Eigen::AngleAxisd(0.6, Eigen::Vector3d::UnitZ()).toRotationMatrix();
  const Eigen::Vector3d dp(2.0, -1.0, 0.5);
  ContactInekfParams p;
  p.estimate_biases = false;
  ContactInekf f(gait.legs, p);
  NavState x0;
  x0.R = dR * data[0].R;
  x0.v = dR * data[0].v;
  x0.p = dR * data[0].p + dp;
  f.initialize(x0);
  f.update(data[0].feet);
  for (size_t k = 1; k < data.size(); ++k) {
    f.predict(data[k - 1].gyro, data[k - 1].acc, dt);
    f.update(data[k].feet);
  }
  const NavState& s = f.state();
  const Eigen::Matrix3d Rt = data.back().R;
  EXPECT_LT(logSO3(s.R.transpose() * dR * Rt).norm(), 5e-3);
  EXPECT_LT((s.p - (dR * data.back().p + dp)).norm(), 0.05);
}

// Bloesch et al. Sec. IV: absolute position and yaw are unobservable, and
// the linearised filter must keep them so (M U = 0, eq. 70).  Process noise
// only removes information, so with the observability constrained Jacobians
// the information u^T P^-1 u along each unobservable direction u (eq. 66,
// evaluated at the linearisation point) never increases.  The plain EKF
// (Jacobians at the latest estimates) gains spurious information along yaw
// (Sec. IV-B).  The opt-in projection of Huang et al. (oc_projection) must
// keep the constraint as well.
TEST(BloeschEkf, ObservabilityConstraintAddsNoInformationAlongUnobservableDirections) {
  const sim::Gait gait;
  const double dt = 0.0025;
  auto data = sim::simulate(gait, 15.0, dt);
  sim::addNoise(&data, 0.01, 0.1, 0.002, 7);
  double yaw_info_gain[3] = {0, 0, 0};
  for (int oc = 0; oc < 3; ++oc) {  // 0 plain EKF, 1 eqs. 71-79, 2 projection
    BloeschEkfParams p;
    p.observability_constrained = oc >= 1;
    p.oc_projection = oc == 2;
    p.noise.gyro = 0.01 * 0.01 * dt;
    p.noise.acc = 0.1 * 0.1 * dt;
    p.noise.gyro_bias = 1e-8;
    p.noise.acc_bias = 1e-6;
    p.prior.orientation = 1e-4;
    p.prior.velocity = 1e-4;
    p.prior.position = 1e-4;
    p.prior.gyro_bias = 1e-6;
    p.prior.acc_bias = 1e-4;
    BloeschEkf f(gait.legs, p);
    NavState x0;
    x0.R = data[0].R;
    x0.v = data[0].v;
    x0.p = data[0].p;
    f.initialize(x0, data[0].feet);
    double prev[4] = {-1, -1, -1, -1};
    for (size_t k = 1; k < data.size(); ++k) {
      f.predict(data[k - 1].gyro, data[k - 1].acc, dt);
      f.update(data[k].feet);
      if (k < 200) continue;  // let the first touch-downs pass
      const auto& lin = f.linearizationPoint();
      const Eigen::MatrixXd info = f.covariance().inverse();
      for (int d = 0; d < 4; ++d) {
        Eigen::VectorXd u = Eigen::VectorXd::Zero(f.dim());
        if (d < 3) {  // translation of the world frame
          const Eigen::Vector3d e = Eigen::Vector3d::Unit(d);
          u.segment<3>(BloeschEkf::kR) = e;
          for (int i = 0; i < gait.legs; ++i) u.segment<3>(f.idxFoot(i)) = e;
        } else {  // rotation about gravity
          const Eigen::Vector3d z = Eigen::Vector3d::UnitZ();
          u.segment<3>(BloeschEkf::kR) = z.cross(lin.r);
          u.segment<3>(BloeschEkf::kV) = z.cross(lin.v);
          u.segment<3>(BloeschEkf::kPhi) = lin.R.transpose() * z;
          for (int i = 0; i < gait.legs; ++i) u.segment<3>(f.idxFoot(i)) = z.cross(lin.p[i]);
        }
        const double J = u.dot(info * u);
        if (prev[d] >= 0) {
          const double gain = J - prev[d];
          if (d == 3) yaw_info_gain[oc] = std::max(yaw_info_gain[oc], gain / prev[d]);
          if (oc >= 1) {
            EXPECT_LE(gain, 1e-6 * prev[d]) << "mode " << oc << " direction " << d << " step " << k;
          }
        }
        prev[d] = J;
      }
    }
  }
  // The plain EKF does gain yaw information somewhere along the run.
  EXPECT_GT(yaw_info_gain[0], 1e-3);
}

// The swing-foot process noise (eq. 21) lets a foothold relocate: after a
// step the foothold estimate must move to the new touch-down point instead
// of staying at the old one.
TEST(BloeschEkf, SwingNoiseRelocatesFoothold) {
  const sim::Gait gait;
  const double dt = 0.0025;
  const auto data = sim::simulate(gait, 3.0, dt);
  BloeschEkf f(gait.legs, BloeschEkfParams());
  NavState x0;
  x0.R = data[0].R;
  x0.v = data[0].v;
  x0.p = data[0].p;
  f.initialize(x0, data[0].feet);
  for (size_t k = 1; k < data.size(); ++k) {
    f.predict(data[k - 1].gyro, data[k - 1].acc, dt);
    f.update(data[k].feet);
    for (int l = 0; l < gait.legs; ++l) {
      const Eigen::Vector3d truth = data[k].p + data[k].R * data[k].feet[l].position;
      if (data[k].feet[l].contact) {
        EXPECT_LT((f.feet()[l] - truth).norm(), 0.05);
      }
    }
  }
}

TEST(Lie, GravityAlignmentHasZeroYaw) {
  const Eigen::Matrix3d R = (Eigen::AngleAxisd(0.2, Eigen::Vector3d::UnitY()) *
                             Eigen::AngleAxisd(-0.3, Eigen::Vector3d::UnitX())).toRotationMatrix();
  const Eigen::Vector3d acc = R.transpose() * Eigen::Vector3d(0, 0, 9.81);
  const Eigen::Matrix3d Re = rotationFromGravity(acc);
  EXPECT_TRUE((Re.transpose() * Eigen::Vector3d(0, 0, 9.81)).isApprox(acc, 1e-12));
  EXPECT_NEAR(yawOf(Re), 0.0, 1e-12);
}

// Yoon et al.: the invariant smoother must follow noise-free data, with and
// without the slip rejection and contact loop methods of Sec. V.
TEST(InvariantSmoother, NoiseFreeTrackingAllModes) {
  const sim::Gait gait;
  const double dt = 0.0025;
  const auto data = sim::simulate(gait, 8.0, dt);
  for (int mode = 0; mode < 2; ++mode) {
    InvariantSmootherParams p;
    p.estimate_biases = false;
    p.window_size = 3;
    p.slip_rejection = mode == 1;
    p.contact_loop = mode == 1;
    InvariantSmoother f(gait.legs, p);
    NavState x0;
    x0.R = data[0].R;
    x0.v = data[0].v;
    x0.p = data[0].p;
    f.initialize(x0, data[0].feet, 0.0);
    double max_pos = 0, max_att = 0;
    for (size_t k = 1; k < data.size(); ++k) {
      f.addMeasurement(data[k - 1].gyro, data[k - 1].acc, dt, data[k].feet);
      ASSERT_LE(f.windowStates(), 4);
      max_pos = std::max(max_pos, (f.state().p - data[k].p).norm());
      max_att = std::max(max_att, logSO3(f.state().R.transpose() * data[k].R).norm());
    }
    EXPECT_LT(max_pos, 0.03) << "mode " << mode;
    EXPECT_LT(max_att, 0.01) << "mode " << mode;
  }
}

// Sec. III-B / IV: every cost is group-affine, so rotating the whole
// problem about gravity rotates the solution and nothing else.  Started
// from a yaw-rotated initial state (an unobservable direction), the
// smoother output is the rotated output to numerical precision.
TEST(InvariantSmoother, YawRotatedProblemGivesRotatedSolution) {
  const sim::Gait gait;
  const double dt = 0.0025;
  auto data = sim::simulate(gait, 3.0, dt);
  sim::addNoise(&data, 0.005, 0.05, 0.002, 11);
  InvariantSmootherParams p;
  p.estimate_biases = false;
  p.noise.gyro = 2.5e-7;
  p.noise.acc = 2.5e-4;
  p.noise.foot_contact = 1e-6;
  p.prior.orientation = 1e-6;
  p.prior.velocity = 1e-6;
  p.prior.position = 1e-6;
  const Eigen::Matrix3d Rz = Eigen::AngleAxisd(0.9, Eigen::Vector3d::UnitZ()).toRotationMatrix();
  InvariantSmoother a(gait.legs, p), b(gait.legs, p);
  NavState x0;
  x0.R = data[0].R;
  x0.v = data[0].v;
  x0.p = data[0].p;
  a.initialize(x0, data[0].feet, 0.0);
  NavState y0 = x0;
  y0.R = Rz * x0.R;
  y0.v = Rz * x0.v;
  y0.p = Rz * x0.p;
  b.initialize(y0, data[0].feet, 0.0);
  double max_dp = 0.0, max_dR = 0.0;
  for (size_t k = 1; k < data.size(); ++k) {
    a.addMeasurement(data[k - 1].gyro, data[k - 1].acc, dt, data[k].feet);
    b.addMeasurement(data[k - 1].gyro, data[k - 1].acc, dt, data[k].feet);
    max_dp = std::max(max_dp, (b.state().p - Rz * a.state().p).norm());
    max_dR = std::max(max_dR, logSO3((Rz * a.state().R).transpose() * b.state().R).norm());
  }
  EXPECT_LT(max_dp, 1e-6);
  EXPECT_LT(max_dR, 1e-8);
}

// Sec. V-A: a foot that slips while the contact flag stays on.  With slip
// rejection, the re-evaluated foot velocity exceeds alpha_v and the slip
// covariance lets the foothold move, so the base estimate is less dragged
// along.
TEST(InvariantSmoother, SlipRejectionReducesErrorWhenAFootSlips) {
  const sim::Gait gait;
  const double dt = 0.0025;
  auto data = sim::simulate(gait, 6.0, dt);
  // Leg 0 slides 1 m/s forward (world x) during every stance after 1 s,
  // but still reports contact; its kinematics follow the true slide.
  std::vector<Eigen::Vector3d> offset(data.size(), Eigen::Vector3d::Zero());
  double slide = 0.0;
  for (size_t k = 1; k < data.size(); ++k) {
    if (data[k].t > 1.0 && data[k].feet[0].contact) slide += 1.0 * dt;
    const Eigen::Vector3d off(slide, 0.0, 0.0);
    data[k].feet[0].position += data[k].R.transpose() * off;
    offset[k] = off;
  }
  for (size_t k = 1; k + 1 < data.size(); ++k)
    data[k].feet[0].velocity = (data[k + 1].feet[0].position - data[k - 1].feet[0].position) / (2 * dt);
  double err[2];
  for (int sr = 0; sr < 2; ++sr) {
    InvariantSmootherParams p;
    p.estimate_biases = false;
    p.noise.foot_contact = 1e-6;
    p.foot_slip = 1.0;
    p.slip_rejection = sr == 1;
    InvariantSmoother f(gait.legs, p);
    NavState x0;
    x0.R = data[0].R;
    x0.v = data[0].v;
    x0.p = data[0].p;
    f.initialize(x0, data[0].feet, 0.0);
    double sq = 0.0;
    for (size_t k = 1; k < data.size(); ++k) {
      f.addMeasurement(data[k - 1].gyro, data[k - 1].acc, dt, data[k].feet);
      sq += (f.state().v - data[k].v).squaredNorm();
    }
    err[sr] = std::sqrt(sq / (data.size() - 1));
  }
  EXPECT_LT(err[1], 0.5 * err[0]) << "velocity RMSE without SR " << err[0] << ", with SR " << err[1];
}

// Sec. V-B: contact loops are built only along runs of static contact, and
// a window of W intervals holds at most W + 1 states.
TEST(InvariantSmoother, ContactLoopsFollowStaticContactRuns) {
  const sim::Gait gait;
  const double dt = 0.0025;
  const auto data = sim::simulate(gait, 2.0, dt);
  InvariantSmootherParams p;
  p.estimate_biases = false;
  p.window_size = 5;
  p.contact_loop = true;
  InvariantSmoother f(gait.legs, p);
  NavState x0;
  x0.R = data[0].R;
  x0.v = data[0].v;
  x0.p = data[0].p;
  f.initialize(x0, data[0].feet, 0.0);
  int with_loops = 0;
  for (size_t k = 1; k < data.size(); ++k) {
    f.addMeasurement(data[k - 1].gyro, data[k - 1].acc, dt, data[k].feet);
    ASSERT_LE(f.windowStates(), 6);
    int stance = 0;
    for (const auto& foot : data[k].feet) stance += foot.contact;
    // A loop needs a foot in contact at the newest state or before it.
    if (f.lastLoopFactors() > 0) ++with_loops;
    EXPECT_LE(f.lastLoopFactors(), gait.legs);
    if (k > 10) EXPECT_GE(f.lastLoopFactors(), stance > 0 ? 1 : 0) << "step " << k;
  }
  EXPECT_GT(with_loops, static_cast<int>(data.size()) / 2);
}

// The simulator moves a foot instantly from its foothold to the nominal
// swing position at lift-off, so the central-difference foot velocity is
// wrong next to a contact change; mark those samples as swing.
std::vector<sim::Sample> withoutContactTransitions(std::vector<sim::Sample> d) {
  std::vector<sim::Sample> out = d;
  for (size_t k = 0; k < d.size(); ++k)
    for (size_t l = 0; l < d[k].feet.size(); ++l) {
      const bool a = d[k > 0 ? k - 1 : k].feet[l].contact, b = d[k + 1 < d.size() ? k + 1 : k].feet[l].contact;
      if (a != d[k].feet[l].contact || b != d[k].feet[l].contact) out[k].feet[l].contact = false;
    }
  return out;
}

// Eqs. 3-4: with exact kinematics the stance-leg mean is the IMU velocity
// in IMU axes.
TEST(Muse, LegOdometryVelocityIsImuVelocity) {
  const sim::Gait gait;
  const double dt = 0.0025;
  const auto data = withoutContactTransitions(sim::simulate(gait, 3.0, dt));
  double max_err = 0.0;
  for (size_t k = 1; k + 1 < data.size(); ++k) {
    Eigen::Vector3d v;
    const int n = Muse::legOdometryVelocity(data[k].feet, data[k].gyro, &v);
    if (n == 0) continue;
    max_err = std::max(max_err, (v - data[k].R.transpose() * data[k].v).norm());
  }
  EXPECT_LT(max_err, 2e-3);
}

// The NLO and the XKF level a tilted initial attitude and estimate the gyro
// bias components that gravity makes observable (x and y for a level IMU):
// accelerometer only with XKF values that let the bias move, and the
// default configuration (pseudo-magnetometer, P0 1e-12).
TEST(Muse, AttitudeObserverLevelsAndEstimatesBias) {
  for (const bool defaults : {false, true}) {
    MuseParams p;
    if (!defaults) {
      p.use_pseudo_magnetometer = false;
      p.xkf_p0 = 1e-4;
      p.xkf_q = 1e-6;
      p.xkf_r_acc = 1e-3;
    }
    Muse f(4, p);
    NavState x0;
    x0.R = expSO3(Eigen::Vector3d(0.08, -0.06, 0.0));
    f.initialize(x0);
    const Eigen::Vector3d bias(0.01, -0.02, 0.0);
    const std::vector<FootMeasurement> feet(4);
    // The bias loop of kp = 10, ki = 0.02 has a time constant of about 50 s.
    for (int k = 0; k < 200000; ++k) f.step(bias, Eigen::Vector3d(0.0, 0.0, 9.81), 0.0025, feet, bias);
    const Eigen::Vector3d up = f.state().R.transpose() * Eigen::Vector3d::UnitZ();
    EXPECT_LT((up - Eigen::Vector3d::UnitZ()).norm(), 1e-3) << defaults;
    EXPECT_LT((f.nloBias().head<2>() - bias.head<2>()).norm(), 1e-3) << defaults;
    EXPECT_LT((f.state().gyro_bias.head<2>() - bias.head<2>()).norm(), 1e-3) << defaults;
  }
}

// kp = 10 lets the NLO follow part of the body acceleration, so the
// attitude error is a few 0.01 rad even without noise.
TEST(Muse, NoiseFreeTrotTracksTruth) {
  const sim::Gait gait;
  const double dt = 0.0025;
  const auto data = withoutContactTransitions(sim::simulate(gait, 8.0, dt));
  for (const bool master : {false, true}) {
    MuseParams p;
    if (master) {
      p.xkf_p0 = 1e-6;
      p.xkf_q = 1e-6;
      p.xkf_r_acc = 1e-3;
      p.xkf_r_mag = 16.0;
      p.fusion_q_pos.setConstant(1e-9);
      p.fusion_q_vel.setConstant(1e-9);
      p.fusion_r_vel.setConstant(1e-11);
    }
    Muse f(gait.legs, p);
    NavState x0;
    x0.R = data[0].R;
    x0.v = data[0].v;
    x0.p = data[0].p;
    f.initialize(x0);
    double max_pos = 0, max_att = 0;
    for (size_t k = 1; k < data.size(); ++k) {
      f.step(data[k - 1].gyro, data[k - 1].acc, dt, data[k].feet, data[k].gyro);
      max_pos = std::max(max_pos, (f.state().p - data[k].p).norm());
      max_att = std::max(max_att, logSO3(f.state().R.transpose() * data[k].R).norm());
    }
    EXPECT_LT(max_pos, 0.1) << (master ? "master" : "main");
    EXPECT_LT(max_att, 0.05) << (master ? "master" : "main");
  }
}
