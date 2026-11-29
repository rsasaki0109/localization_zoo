// SO(3) and SE_K(3) helpers shared by the leg odometry filters.
#pragma once

#include <Eigen/Dense>

namespace leg_odometry {

inline Eigen::Matrix3d skew(const Eigen::Vector3d& v) {
  Eigen::Matrix3d S;
  S << 0.0, -v.z(), v.y(), v.z(), 0.0, -v.x(), -v.y(), v.x(), 0.0;
  return S;
}

// Exp map of so(3).
inline Eigen::Matrix3d expSO3(const Eigen::Vector3d& w) {
  const double theta = w.norm();
  const Eigen::Matrix3d W = skew(w);
  if (theta < 1e-10) return Eigen::Matrix3d::Identity() + W;
  return Eigen::Matrix3d::Identity() + std::sin(theta) / theta * W +
         (1.0 - std::cos(theta)) / (theta * theta) * W * W;
}

// Left Jacobian of SO(3).
inline Eigen::Matrix3d leftJacobianSO3(const Eigen::Vector3d& w) {
  const double theta = w.norm();
  const Eigen::Matrix3d W = skew(w);
  if (theta < 1e-10) return Eigen::Matrix3d::Identity() + 0.5 * W;
  return Eigen::Matrix3d::Identity() + (1.0 - std::cos(theta)) / (theta * theta) * W +
         (theta - std::sin(theta)) / (theta * theta * theta) * W * W;
}

// Log map of SO(3).
inline Eigen::Vector3d logSO3(const Eigen::Matrix3d& R) {
  const Eigen::AngleAxisd aa(R);
  return aa.angle() * aa.axis();
}

// Rotation that takes the measured specific force direction to +z of the
// world frame with zero yaw (roll/pitch from gravity).
inline Eigen::Matrix3d rotationFromGravity(const Eigen::Vector3d& acc_body) {
  // Body z axis expressed in world: the specific force at rest is +g up.
  const Eigen::Vector3d up_body = acc_body.normalized();
  const double roll = std::atan2(up_body.y(), up_body.z());
  const double pitch = std::atan2(-up_body.x(), std::sqrt(up_body.y() * up_body.y() + up_body.z() * up_body.z()));
  return (Eigen::AngleAxisd(pitch, Eigen::Vector3d::UnitY()) *
          Eigen::AngleAxisd(roll, Eigen::Vector3d::UnitX()))
      .toRotationMatrix();
}

}  // namespace leg_odometry
