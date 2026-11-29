// Minimal URDF forward kinematics for leg odometry.
//
// Only what leg odometry needs: serial chains of fixed / revolute /
// continuous / prismatic joints from one root link to a foot (or sole)
// frame, the foot position in the root frame, and its Jacobian with respect
// to the actuated joints of the chain.  Works for quadrupeds and humanoids.
#pragma once

#include <Eigen/Dense>
#include <map>
#include <string>
#include <vector>

namespace leg_odometry {

struct UrdfJoint {
  std::string name;
  std::string type;  // fixed, revolute, continuous, prismatic
  std::string parent;
  std::string child;
  Eigen::Isometry3d origin = Eigen::Isometry3d::Identity();
  Eigen::Vector3d axis = Eigen::Vector3d::UnitX();
};

class UrdfModel {
 public:
  static UrdfModel fromFile(const std::string& path);
  static UrdfModel fromString(const std::string& xml);

  const std::map<std::string, UrdfJoint>& joints() const { return joints_; }
  bool hasLink(const std::string& link) const;
  // Joints from `root` down to `tip`, root first.  Throws if `tip` is not
  // below `root`.
  std::vector<const UrdfJoint*> chain(const std::string& root, const std::string& tip) const;
  // Fixed transform root -> link, for a chain made of fixed joints only
  // (e.g. base -> imu_link).
  Eigen::Isometry3d fixedTransform(const std::string& root, const std::string& link) const;

 private:
  std::map<std::string, UrdfJoint> joints_;          // by joint name
  std::map<std::string, std::string> parent_joint_;  // child link -> joint name
};

// One kinematic chain (one leg).
class LegChain {
 public:
  LegChain() = default;
  LegChain(const UrdfModel& model, const std::string& root, const std::string& foot);

  // Names of the actuated joints, root first.
  const std::vector<std::string>& jointNames() const { return actuated_names_; }
  int dof() const { return static_cast<int>(actuated_names_.size()); }

  // Foot position in the root frame and d(position)/d(q) (3 x dof), q in the
  // order of jointNames().
  void compute(const Eigen::VectorXd& q, Eigen::Vector3d* position, Eigen::MatrixXd* jacobian) const;

 private:
  struct Step {
    Eigen::Isometry3d origin;
    Eigen::Vector3d axis;
    int q_index = -1;  // -1: fixed
    bool prismatic = false;
  };
  std::vector<Step> steps_;
  std::vector<std::string> actuated_names_;
};

// URDF rpy -> rotation (R = Rz(yaw) Ry(pitch) Rx(roll)).
Eigen::Matrix3d rotationFromRpy(double roll, double pitch, double yaw);

}  // namespace leg_odometry
