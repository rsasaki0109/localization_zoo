// Robot description for leg odometry: URDF chains from the base link to each
// foot, the IMU mounting, and the CSV column names of joints and contacts.
#pragma once

#include <Eigen/Dense>
#include <string>
#include <vector>

#include "leg_odometry/types.h"
#include "leg_odometry/urdf_kinematics.h"

namespace leg_odometry {

struct LegSpec {
  std::string name;            // e.g. LF
  std::string foot_frame;      // URDF link of the contact point
  std::string contact_column;  // CSV column, 1 = contact
};

struct RobotConfig {
  std::string urdf;
  std::string base_link = "base";
  std::string imu_link;  // empty: IMU at the base link
  std::string joint_position_prefix = "joint_pos_";
  std::vector<LegSpec> legs;
};

// Text config, one item per line ('#' comments):
//   urdf <path>            (relative paths are relative to the config file)
//   base_link <link>
//   imu_link <link>
//   joint_position_prefix <prefix>
//   leg <name> <foot_frame> <contact_column>
RobotConfig loadRobotConfig(const std::string& path);

class RobotKinematics {
 public:
  RobotKinematics(const UrdfModel& model, const RobotConfig& config);

  int numLegs() const { return static_cast<int>(chains_.size()); }
  const LegChain& chain(int leg) const { return chains_[leg]; }
  const Eigen::Isometry3d& baseToImu() const { return T_base_imu_; }

  // Foot position in the IMU frame and its encoder covariance J R_a J^T.
  // ignore_lever_arm (not in either paper, default off): keep the IMU axes
  // but measure the foot from the base origin, as the IIT DLS benchmark's
  // filters do.
  FootMeasurement foot(int leg, const Eigen::VectorXd& q, bool contact, double encoder_variance,
                       bool ignore_lever_arm = false, const Eigen::VectorXd* qdot = nullptr) const;

 private:
  std::vector<LegChain> chains_;
  Eigen::Isometry3d T_base_imu_ = Eigen::Isometry3d::Identity();
};

}  // namespace leg_odometry
